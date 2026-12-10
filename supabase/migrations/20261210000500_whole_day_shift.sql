-- Shift reports at every base.
--
--   Mombasa (bases.has_shifts): 1st, 2nd and 3rd shift, shunting trucks only (as before).
--   Nairobi, Naivasha:          one shift report for the whole day (shift = 'Day'), with every
--                               allocated truck: transport, loading, yard, standby ... (trips or NIL).


-- The shifts a base reports. ('Day' / 'Night' stay valid at shift bases for old reports.)
create or replace function app.shift_ok(p_base text, p_shift text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select case when app.base_has_shifts(p_base) then p_shift in ('1st', '2nd', '3rd', 'Day', 'Night')
              else p_shift = 'Day' end
$$;

create or replace function app.shift_hint(p_base text) returns text
language sql stable security definer set search_path = ''
as $$
  select case when app.base_has_shifts(p_base) then 'Choose the shift.'
              else coalesce((select b.name from public.bases b where b.id = p_base), 'This base')
                   || ' has one shift report for the whole day.' end
$$;
revoke all on function app.shift_ok(text, text), app.shift_hint(text) from public;
grant execute on function app.shift_ok(text, text), app.shift_hint(text) to authenticated;

create or replace function app.shift_base_check() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if not app.shift_ok(new.base_id, new.shift) then
    raise exception '%', app.shift_hint(new.base_id) using errcode = '22023';
  end if;
  return new;
end
$$;
drop trigger shift_base_check on public.shift_reports;
create trigger shift_base_check before insert or update of base_id, shift on public.shift_reports
  for each row execute function app.shift_base_check();

-- Close shift: any base, with the shift that base uses.
create or replace function public.close_shift(p_date date, p_base text, p_shift text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_missing text[];
  v_id      uuid;
begin
  if not app.can_close_shift(p_base, p_date) then
    return jsonb_build_object('ok', false, 'error', 'You can''t close shift reports for this base on this date.');
  end if;
  if p_shift is null or not app.shift_ok(p_base, p_shift) then
    return jsonb_build_object('ok', false, 'error', app.shift_hint(p_base));
  end if;
  v_missing := app.unreported_trucks(p_date, p_base, p_shift);
  if cardinality(v_missing) > 0 then
    return jsonb_build_object('ok', false, 'missing', to_jsonb(v_missing),
      'error', 'Report these trucks first, or mark them NIL: ' || array_to_string(v_missing, ', ') || '.');
  end if;
  insert into public.shift_reports (date, shift, base_id) values (p_date, p_shift, p_base)
  on conflict (date, shift, base_id) do nothing;
  update public.shift_reports r set closed_at = now(), closed_by = auth.uid(),
         closed_by_name = (select p.full_name from public.profiles p where p.id = auth.uid())
   where r.date = p_date and r.shift = p_shift and r.base_id = p_base and r.closed_at is null
  returning r.id into v_id;
  return jsonb_build_object('ok', true, 'already', v_id is null);
end
$$;

-- save_trip_lines: the shift must suit the base.
create or replace function public.save_trip_lines(p jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid      uuid := auth.uid();
  v_date     date;
  v_base     text := p ->> 'base_id';
  v_shift    text := p ->> 'shift';
  v_truck    uuid;
  v_plate    text;
  v_alloc    uuid;
  v_client   uuid;
  v_report   uuid;
  v_confirm  text[];
  v_errors   jsonb := '[]'::jsonb;
  v_ids      uuid[];
  v_trips    int;
  v_units    numeric;
  v_new      uuid;
  r          record;
begin
  begin
    v_date  := (p ->> 'date')::date;
    v_truck := nullif(p ->> 'truck_id', '')::uuid;
  exception when others then
    v_date := null;
  end;

  if v_uid is null or v_date is null or v_base is null
     or not app.can_write_shift(v_base, v_date) then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'code', 'forbidden', 'message', 'You can''t enter shift reports for this base on this date.')));
  end if;
  if v_shift is null or not app.shift_ok(v_base, v_shift) then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'field', 'shift', 'code', 'required', 'message', app.shift_hint(v_base))));
  end if;
  if v_date > app.today() then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'field', 'date', 'code', 'future', 'message', 'That shift hasn''t happened yet.')));
  end if;
  -- Rule 7: Night and 3rd shift (23:00 - 05:30) run past midnight
  if v_shift in ('Night', '3rd') and not app.night_shift_started(v_date, now()) then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'field', 'date', 'code', 'night_shift_date',
      'message', 'Tonight''s ' || v_shift || ' shift hasn''t started yet. A ' || v_shift
                 || ' shift report posted in the morning belongs to ' || to_char(v_date - 1, 'DD/MM/YYYY') || '.')));
  end if;

  select k.plate into v_plate from public.trucks k where k.id = v_truck;
  if v_plate is null then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'field', 'truck', 'code', 'required', 'message', 'Choose a truck.')));
  end if;

  -- Rule 9: the truck's active line on the allocation this shift works to (if any):
  -- the shift's own allocation, else the whole day's, else the latest earlier shift's
  select a.id, j.client_id into v_alloc, v_client
  from public.allocation_trucks a join public.allocation_jobs j on j.id = a.job_id
  where a.truck_id = v_truck and a.date = v_date and a.base_id = v_base and a.status = 'active'
    and a.slot = app.effective_slot(v_date, v_base, v_shift)
  limit 1;

  select coalesce(array_agg(app.normalize_ref(x)), '{}') into v_confirm
  from jsonb_array_elements_text(coalesce(p -> 'confirm_containers', '[]'::jsonb)) x;

  select r2.id into v_report from public.shift_reports r2
  where r2.date = v_date and r2.shift = v_shift and r2.base_id = v_base;

  if exists (select 1 from public.shift_reports r2 where r2.id = v_report and r2.closed_at is not null) then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'code', 'closed',
      'message', 'This shift report is closed. Ask someone who can reopen shift reports to make changes.')));
  end if;

  drop table if exists pg_temp._lines, pg_temp._mine;

  -- the truck's lines already saved in this shift report (replaced by this save)
  create temp table _mine on commit drop as
  select t.id from public.trip_lines t
  where t.shift_report_id = v_report and t.truck_id = v_truck;

  create temp table _lines on commit drop as
  select (l.ord - 1)::int                                   as li,
         nullif(l.v ->> 'id', '')::uuid                     as id,
         nullif(l.v ->> 'trips', '')::numeric               as trips_in,
         nullif(l.v ->> 'units', '')::numeric               as units,
         nullif(l.v ->> 'unit_type', '')                    as unit_type,
         app.normalize_ref(l.v ->> 'container_no')          as container_no,
         app.normalize_ref(l.v ->> 'dn_or_gate_pass')       as dn,
         nullif(l.v ->> 'weight_t', '')::numeric            as weight_t,
         nullif(trim(l.v ->> 'remarks'), '')                as remarks,
         nullif(l.v ->> 'nil_reason', '')                   as nil_reason,
         coalesce((l.v ->> 'on_road')::boolean, false)      as on_road,
         null::int                                          as trips
  from jsonb_array_elements(coalesce(p -> 'lines', '[]'::jsonb)) with ordinality l(v, ord);

  -- ---- checks on each line ---------------------------------------------------
  for r in select * from pg_temp._lines x
           where x.id is not null and x.id not in (select m.id from pg_temp._mine m) loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'trips', 'code', 'row_stale',
      'message', 'This line was changed by someone else. Reload the page.');
  end loop;
  for r in select * from pg_temp._lines x where x.unit_type is not null
           and x.unit_type not in ('containers', 'coils', 'bags') loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'unit_type', 'code', 'invalid',
      'message', 'Unknown unit type.');
  end loop;
  for r in select * from pg_temp._lines x
           where x.trips_in < 0 or x.trips_in <> trunc(x.trips_in) or x.trips_in > 50 loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'trips', 'code', 'invalid',
      'message', 'Trips must be a whole number from 0 to 50.');
  end loop;
  for r in select * from pg_temp._lines x where x.units < 0 or x.units > 10000 loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'units', 'code', 'invalid',
      'message', 'Check the number of units.');
  end loop;
  for r in select * from pg_temp._lines x where x.weight_t < 0 or x.weight_t > 200 loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'weight_t', 'code', 'invalid',
      'message', 'Weight is in tonnes (0 to 200).');
  end loop;
  for r in select * from pg_temp._lines x
           where x.trips_in is null and x.units is null and x.unit_type is distinct from 'bags' loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'trips', 'code', 'required',
      'message', 'Enter the trips (0 = NIL).');
  end loop;
  if jsonb_array_length(v_errors) > 0 then
    return jsonb_build_object('ok', false, 'errors', v_errors);
  end if;

  -- ---- Rule 8: units -----------------------------------------------------------
  update pg_temp._lines x set
    trips = case x.unit_type
              when 'containers' then coalesce(x.units, x.trips_in)::int
              when 'bags' then coalesce(x.trips_in::int, app.loads_for_bags(x.units))
              else coalesce(x.trips_in, 0)::int
            end,
    units = case x.unit_type
              when 'containers' then coalesce(x.units, x.trips_in)
              else x.units
            end
  where true;  -- Supabase (pg_safeupdate) refuses an UPDATE without WHERE
  for r in select * from pg_temp._lines x where x.unit_type = 'containers' and x.units <> trunc(x.units) loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'units', 'code', 'invalid',
      'message', 'Containers must be a whole number.');
  end loop;
  -- NIL: say why the truck didn't work
  for r in select * from pg_temp._lines x where x.nil_reason is not null
           and x.nil_reason not in ('breakdown', 'no_cargo', 'waiting', 'driver_absent', 'other') loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'nil_reason', 'code', 'invalid',
      'message', 'Choose a reason from the list.');
  end loop;
  -- still on the road: needs the trips it is carrying
  for r in select * from pg_temp._lines x where x.on_road and x.trips = 0 and coalesce(x.units, 0) = 0 loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'trips', 'code', 'required',
      'message', 'A trip on the road: enter its trips (at least 1).');
  end loop;
  -- a trip that already arrived here from an earlier shift can't go back on the road
  for r in select x.* from pg_temp._lines x join public.trip_lines t on t.id = x.id
           where x.on_road and t.arrived_at is not null loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'on_road', 'code', 'arrived',
      'message', 'This trip has already arrived.');
  end loop;
  for r in select * from pg_temp._lines x
           where x.trips = 0 and coalesce(x.units, 0) = 0 and x.nil_reason is null and not x.on_road loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'nil_reason', 'code', 'required',
      'message', 'NIL: say why the truck didn''t work.');
  end loop;
  for r in select * from pg_temp._lines x where x.nil_reason = 'other' and x.remarks is null loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'remarks', 'code', 'required',
      'message', 'Type the reason in Remarks.');
  end loop;
  update pg_temp._lines x set nil_reason = null where x.trips > 0 or coalesce(x.units, 0) > 0 or x.on_road;

  for r in select * from pg_temp._lines x where x.unit_type = 'bags' and x.trips > 0 and coalesce(x.units, 0) = 0 loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'units', 'code', 'required',
      'message', 'Enter the number of bags.');
  end loop;

  -- ---- Rule 4: DN / gate pass unique forever ----------------------------------
  for r in select x.li, x.dn from pg_temp._lines x
           where x.dn is not null
             and exists (select 1 from pg_temp._lines y where y.dn = x.dn and y.li < x.li) loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'dn_or_gate_pass', 'code', 'dn_duplicate',
      'message', r.dn || ' is twice on this truck.');
  end loop;
  for r in
    select distinct on (x.li) x.li, x.dn, t.date, t.shift, k.plate
    from pg_temp._lines x
    join public.trip_lines t on t.dn_or_gate_pass = x.dn
    join public.trucks k on k.id = t.truck_id
    where x.dn is not null and t.id not in (select m.id from pg_temp._mine m)
    order by x.li, t.date
  loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'dn_or_gate_pass', 'code', 'dn_used',
      'message', r.dn || ' was used on ' || to_char(r.date, 'DD/MM') || ' for ' || r.plate
                 || ' (' || r.shift || ' shift).');
  end loop;

  if jsonb_array_length(v_errors) > 0 then
    return jsonb_build_object('ok', false, 'errors', v_errors);
  end if;

  -- ---- Rule 5: container already reported on this truck for this client -------
  for r in
    select distinct on (x.li) x.li, x.container_no, t.date, t.shift
    from pg_temp._lines x
    join public.trip_lines t
      on t.container_no = x.container_no and t.truck_id = v_truck
     and t.date between v_date - 2 and v_date
    left join public.allocation_trucks a on a.id = t.allocation_truck_id
    left join public.allocation_jobs j on j.id = a.job_id
    where x.container_no is not null
      and t.id not in (select m.id from pg_temp._mine m)
      and j.client_id is not distinct from v_client
      and not (x.container_no = any (v_confirm))
    order by x.li, t.date desc
  loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'container_no', 'code', 'container_repeat',
      'can_confirm', true, 'container', r.container_no,
      'message', 'Container ' || r.container_no || ' was already reported for ' || v_plate || ' on '
                 || to_char(r.date, 'DD/MM') || ' (' || r.shift || ' shift). Count it again?');
  end loop;
  -- the same container twice on this truck in this save
  for r in select x.li, x.container_no from pg_temp._lines x
           where x.container_no is not null and not (x.container_no = any (v_confirm))
             and exists (select 1 from pg_temp._lines y where y.container_no = x.container_no and y.li < x.li) loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'container_no', 'code', 'container_repeat',
      'can_confirm', true, 'container', r.container_no,
      'message', 'Container ' || r.container_no || ' is twice on this truck. Count it again?');
  end loop;

  if jsonb_array_length(v_errors) > 0 then
    return jsonb_build_object('ok', false, 'errors', v_errors);
  end if;

  -- ---- write -------------------------------------------------------------------
  begin
    if v_report is null then
      insert into public.shift_reports (date, shift, base_id) values (v_date, v_shift, v_base)
      on conflict (date, shift, base_id) do nothing
      returning id into v_report;
      if v_report is null then
        select r2.id into v_report from public.shift_reports r2
        where r2.date = v_date and r2.shift = v_shift and r2.base_id = v_base;
      end if;
    end if;

    delete from public.trip_lines t
     where t.id in (select m.id from pg_temp._mine m)
       and t.id not in (select x.id from pg_temp._lines x where x.id is not null);

    -- free DN numbers first so two lines can swap them
    update public.trip_lines t set dn_or_gate_pass = null
      from pg_temp._lines x
     where x.id = t.id and t.dn_or_gate_pass is distinct from x.dn;

    -- On the road: the numbers wait in road_* and count 0 until the trip arrives (mark_trip_arrived).
    -- A trip that arrived from an earlier shift keeps the allocation it left on.
    update public.trip_lines t
       set trips = case when x.on_road then 0 else x.trips end,
           units = case when x.on_road then null else x.units end,
           weight_t = case when x.on_road then null else x.weight_t end,
           road_trips = case when x.on_road then x.trips end,
           road_units = case when x.on_road then x.units end,
           road_weight_t = case when x.on_road then x.weight_t end,
           on_road = x.on_road,
           started_date = case when x.on_road then coalesce(t.started_date, v_date) else t.started_date end,
           started_shift = case when x.on_road then coalesce(t.started_shift, v_shift) else t.started_shift end,
           unit_type = x.unit_type, container_no = x.container_no,
           dn_or_gate_pass = x.dn, remarks = x.remarks, nil_reason = x.nil_reason,
           allocation_truck_id = case when t.arrived_at is not null then t.allocation_truck_id else v_alloc end
      from pg_temp._lines x
     where x.id = t.id;

    v_ids := '{}';
    for r in select * from pg_temp._lines x order by x.li loop
      if r.id is null then
        insert into public.trip_lines (shift_report_id, truck_id, allocation_truck_id, trips, units, unit_type,
                                       container_no, dn_or_gate_pass, weight_t, remarks, nil_reason, created_at,
                                       on_road, road_trips, road_units, road_weight_t, started_date, started_shift)
        values (v_report, v_truck, v_alloc,
                case when r.on_road then 0 else r.trips end, case when r.on_road then null else r.units end, r.unit_type,
                r.container_no, r.dn, case when r.on_road then null else r.weight_t end, r.remarks, r.nil_reason,
                clock_timestamp(),  -- keeps the lines in order
                r.on_road, case when r.on_road then r.trips end, case when r.on_road then r.units end,
                case when r.on_road then r.weight_t end,
                case when r.on_road then v_date end, case when r.on_road then v_shift end)
        returning id into v_new;
        v_ids := v_ids || v_new;
      else
        v_ids := v_ids || r.id;
      end if;
    end loop;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'field', 'dn_or_gate_pass', 'code', 'conflict',
      'message', 'That DN / gate pass number was just saved by someone else. Reload and check it.')));
  end;

  select coalesce(sum(t.trips), 0), sum(t.units)
    into v_trips, v_units
  from public.trip_lines t where t.shift_report_id = v_report and t.truck_id = v_truck;

  return jsonb_build_object('ok', true, 'line_ids', coalesce(to_jsonb(v_ids), '[]'::jsonb),
                            'trips', v_trips, 'units', v_units, 'on_allocation', v_alloc is not null);
end
$$;

-- Close shift waits for: shunting trucks (Mombasa shifts), every allocated truck (whole day elsewhere).
create or replace function app.unreported_trucks(p_date date, p_base text, p_shift text) returns text[]
language sql stable security definer set search_path = ''
as $$
  select coalesce(array_agg(k.plate order by k.plate), '{}')
  from public.allocation_trucks a
  join public.allocation_jobs j on j.id = a.job_id
  left join public.job_types jt on jt.id = j.job_type_id
  join public.trucks k on k.id = a.truck_id
  left join public.statuses s on s.id = j.status_id
  where a.date = p_date and a.base_id = p_base and a.status = 'active' and coalesce(s.name, '') <> 'Cancelled'
    and a.slot = app.effective_slot(p_date, p_base, p_shift)
    -- Mombasa's shift reports are for shunting; the whole-day report elsewhere has every allocated truck
    and (coalesce(jt.is_shunting, false) or not app.base_has_shifts(p_base))
    and not exists (select 1 from public.trip_lines t
                     where t.truck_id = a.truck_id and t.date = p_date and t.base_id = p_base and t.shift = p_shift)
    -- on the road during this shift counts as reported
    and not exists (select 1 from public.trip_lines t
                     where t.truck_id = a.truck_id and t.base_id = p_base and t.started_date is not null
                       and app.shift_key(t.started_date, t.started_shift) <= app.shift_key(p_date, p_shift)
                       and (t.on_road or app.shift_key(t.date, t.shift) >= app.shift_key(p_date, p_shift)))
$$;

-- Arrived: also in a whole-day report.
create or replace function public.mark_trip_arrived(p_line uuid, p_date date, p_base text, p_shift text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v      public.trip_lines%rowtype;
  v_report uuid;
begin
  if p_shift is null or not app.shift_ok(p_base, p_shift) then
    return jsonb_build_object('ok', false, 'error', app.shift_hint(p_base));
  end if;
  if auth.uid() is null or p_date is null or not app.can_write_shift(p_base, p_date) then
    return jsonb_build_object('ok', false, 'error', 'You can''t enter shift reports for this base on this date.');
  end if;
  if p_date > app.today() or (p_shift = '3rd' and not app.night_shift_started(p_date, now())) then
    return jsonb_build_object('ok', false, 'error', 'That shift hasn''t started yet.');
  end if;
  select * into v from public.trip_lines t where t.id = p_line for update;
  if not found or not v.on_road then
    return jsonb_build_object('ok', false, 'error', 'This trip is no longer on the road. Reload the page.');
  end if;
  if v.base_id <> p_base then
    return jsonb_build_object('ok', false, 'error', 'This trip belongs to another base.');
  end if;
  if app.shift_key(p_date, p_shift) < app.shift_key(v.started_date, v.started_shift) then
    return jsonb_build_object('ok', false, 'error', 'It can''t arrive before the shift it left in.');
  end if;

  select r.id into v_report from public.shift_reports r where r.date = p_date and r.shift = p_shift and r.base_id = p_base;
  if exists (select 1 from public.shift_reports r where r.id = v_report and r.closed_at is not null) then
    return jsonb_build_object('ok', false, 'error', 'This shift report is closed. Reopen it first.');
  end if;
  if v_report is null then
    insert into public.shift_reports (date, shift, base_id) values (p_date, p_shift, p_base)
    on conflict (date, shift, base_id) do nothing returning id into v_report;
    if v_report is null then
      select r.id into v_report from public.shift_reports r where r.date = p_date and r.shift = p_shift and r.base_id = p_base;
    end if;
  end if;

  update public.trip_lines t
     set on_road = false, trips = coalesce(v.road_trips, 0), units = v.road_units, weight_t = v.road_weight_t,
         road_trips = null, road_units = null, road_weight_t = null,
         shift_report_id = v_report,   -- the trigger copies its date / base / shift
         arrived_at = now(), arrived_by = auth.uid(),
         arrived_by_name = (select p.full_name from public.profiles p where p.id = auth.uid())
   where t.id = p_line;
  return jsonb_build_object('ok', true, 'moved', v_report <> v.shift_report_id);
end
$$;
