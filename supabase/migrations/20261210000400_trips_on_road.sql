-- Trips still on the road when the shift ends.
--
-- A trip line can be saved "still on the road" (on_road). It then counts 0 where it was entered:
-- its trips / units / weight wait in road_trips / road_units / road_weight_t. Every later shift
-- report at that base shows it as "On the road since <date> <shift>" until someone taps Arrived
-- (mark_trip_arrived): the numbers go back into trips / units / weight and the line moves into the
-- shift it arrived in, so it counts there. started_date / started_shift keep where it left from.
-- A truck on the road during a shift counts as reported (no NIL needed to close the shift).

alter table public.trip_lines
  add column on_road         boolean not null default false,
  add column road_trips      int check (road_trips >= 0),
  add column road_units      numeric(10, 2) check (road_units >= 0),
  add column road_weight_t   numeric(10, 3) check (road_weight_t >= 0),
  add column started_date    date,
  add column started_shift   text,
  add column arrived_at      timestamptz,
  add column arrived_by      uuid,
  add column arrived_by_name text,
  add constraint on_road_counts_zero check (not on_road or (trips = 0 and units is null and weight_t is null)),
  add constraint on_road_started check (not on_road or (started_date is not null and started_shift is not null));
create index trip_lines_on_road_idx on public.trip_lines (base_id) where on_road;

-- Order of shifts: 1st, 2nd, 3rd of a day, then the next day's 1st (old Day / Night count as 1st / 3rd).
create or replace function app.shift_key(p_date date, p_shift text) returns int
language sql immutable set search_path = ''
as $$
  select (p_date - date '2000-01-01') * 10
         + case p_shift when '1st' then 1 when 'Day' then 1 when '2nd' then 2 when '3rd' then 3 when 'Night' then 3 else 0 end
$$;
revoke all on function app.shift_key(date, text) from public;
grant execute on function app.shift_key(date, text) to authenticated;

-- The trips on the road at a base (any day: a long trip may be on the road for days).
create or replace function public.road_trips(p_base text)
returns table (id uuid, truck_id uuid, plate text, started_date date, started_shift text,
               trips int, units numeric, unit_type text, container_no text, dn_or_gate_pass text,
               weight_t numeric, remarks text, client text)
language sql stable security definer set search_path = ''
as $$
  select t.id, t.truck_id, k.plate, t.started_date, t.started_shift, t.road_trips, t.road_units, t.unit_type,
         t.container_no, t.dn_or_gate_pass, t.road_weight_t, t.remarks, c.name
  from public.trip_lines t
  join public.trucks k on k.id = t.truck_id
  left join public.allocation_trucks a on a.id = t.allocation_truck_id
  left join public.allocation_jobs j on j.id = a.job_id
  left join public.clients c on c.id = j.client_id
  where t.on_road and t.base_id = p_base and app.is_active_user()
  order by t.started_date, app.shift_key(t.started_date, t.started_shift), k.plate
$$;
revoke all on function public.road_trips(text) from public, anon;
grant execute on function public.road_trips(text) to authenticated;

-- Arrived: the trip counts in the shift it arrived in.
create or replace function public.mark_trip_arrived(p_line uuid, p_date date, p_base text, p_shift text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v      public.trip_lines%rowtype;
  v_report uuid;
begin
  if p_shift is null or p_shift not in ('1st', '2nd', '3rd') then
    return jsonb_build_object('ok', false, 'error', 'Choose the shift.');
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
revoke all on function public.mark_trip_arrived(uuid, date, text, text) from public, anon;
grant execute on function public.mark_trip_arrived(uuid, date, text, text) to authenticated;

-- save_trip_lines: as before, plus on_road per line.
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
  if v_shift is null or v_shift not in ('1st', '2nd', '3rd', 'Day', 'Night') then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'field', 'shift', 'code', 'required', 'message', 'Choose the shift.')));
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

-- Close shift: a truck on the road during the shift counts as reported.
create or replace function app.unreported_trucks(p_date date, p_base text, p_shift text) returns text[]
language sql stable security definer set search_path = ''
as $$
  select coalesce(array_agg(k.plate order by k.plate), '{}')
  from public.allocation_trucks a
  join public.allocation_jobs j on j.id = a.job_id
  join public.job_types jt on jt.id = j.job_type_id and jt.is_shunting
  join public.trucks k on k.id = a.truck_id
  left join public.statuses s on s.id = j.status_id
  where a.date = p_date and a.base_id = p_base and a.status = 'active' and coalesce(s.name, '') <> 'Cancelled'
    and a.slot = app.effective_slot(p_date, p_base, p_shift)
    and not exists (select 1 from public.trip_lines t
                     where t.truck_id = a.truck_id and t.date = p_date and t.base_id = p_base and t.shift = p_shift)
    -- on the road during this shift counts as reported
    and not exists (select 1 from public.trip_lines t
                     where t.truck_id = a.truck_id and t.base_id = p_base and t.started_date is not null
                       and app.shift_key(t.started_date, t.started_shift) <= app.shift_key(p_date, p_shift)
                       and (t.on_road or app.shift_key(t.date, t.shift) >= app.shift_key(p_date, p_shift)))
$$;

-- Dashboard: an 'on_road' flag instead of 'no shift report' / 'zero trips' / 'idle'.
create or replace function public.fleet_status(p_date date, p_base text default null)
returns table (
  truck_id uuid, plate text, truck_base_id text, alloc_base_id text, ownership text,
  job_id uuid, job_type text, is_shunting boolean, client text, vessel text,
  from_place text, to_place text, status text, driver text, trailer text,
  trips int, units numeric, unit_type text, report_lines int, shifts text[],
  last_active date, idle_days int, flags text[]
)
language plpgsql stable security invoker set search_path = ''
as $$
#variable_conflict use_column
begin
  perform app.require_read_all();
  return query
  with alloc as (
    -- a truck on several shift allocations that day: its latest one
    select distinct on (a.truck_id) a.truck_id, a.base_id, a.job_id, a.driver_id, a.trailer_id
    from public.allocation_trucks a
    join public.allocation_jobs j on j.id = a.job_id
    left join public.statuses s on s.id = j.status_id
    where a.date = p_date and a.status = 'active' and coalesce(s.name, '') <> 'Cancelled'
    order by a.truck_id, app.slot_rank(a.slot) desc
  ),
  trip as (
    select t.truck_id, sum(t.trips)::int trips, sum(t.units) units, max(t.unit_type) unit_type,
           count(*)::int lines, array_agg(distinct t.shift order by t.shift) shifts
    from public.trip_lines t where t.date = p_date group by t.truck_id
  ),
  road as (
    -- on the road that day: left on or before it and hadn't arrived by the end of it
    select distinct t.truck_id from public.trip_lines t
    where t.started_date <= p_date and (t.on_road or t.date > p_date)
  ),
  last_alloc as (
    select a.truck_id, max(a.date) d from public.allocation_trucks a
    join public.allocation_jobs j on j.id = a.job_id
    left join public.statuses s on s.id = j.status_id
    where a.date <= p_date and a.status = 'active' and coalesce(s.name, '') <> 'Cancelled'
    group by a.truck_id
  ),
  last_trip as (
    select t.truck_id, max(t.date) d from public.trip_lines t
    where t.date <= p_date and t.trips > 0 group by t.truck_id
  ),
  rows as (
    select k.id, k.plate, k.base_id kbase, k.ownership,
           al.base_id abase, al.job_id, jt.name jt, coalesce(jt.is_shunting, false) shunting,
           c.name client, j.vessel, fp.name fp, tp.name tp, st.name st,
           d.full_name driver, r.plate trailer,
           coalesce(tr.trips, 0) trips, tr.units, tr.unit_type, coalesce(tr.lines, 0) lines, tr.shifts,
           greatest(la.d, lt.d) last_active, (rd.truck_id is not null) on_road
    from public.trucks k
    left join alloc al on al.truck_id = k.id
    left join public.allocation_jobs j on j.id = al.job_id
    left join public.job_types jt on jt.id = j.job_type_id
    left join public.clients c on c.id = j.client_id
    left join public.places fp on fp.id = j.from_place_id
    left join public.places tp on tp.id = j.to_place_id
    left join public.statuses st on st.id = j.status_id
    left join public.drivers d on d.id = al.driver_id
    left join public.trailers r on r.id = al.trailer_id
    left join trip tr on tr.truck_id = k.id
    left join last_alloc la on la.truck_id = k.id
    left join last_trip lt on lt.truck_id = k.id
    left join road rd on rd.truck_id = k.id
    where k.merged_into_id is null
      and (k.active or al.truck_id is not null or tr.truck_id is not null)
      and (p_base is null or k.base_id = p_base or al.base_id = p_base)
  )
  select x.id, x.plate, x.kbase, x.abase, x.ownership,
         x.job_id, x.jt, x.shunting, x.client, x.vessel, x.fp, x.tp, x.st, x.driver, x.trailer,
         x.trips, x.units, x.unit_type, x.lines, coalesce(x.shifts, '{}'),
         x.last_active,
         case when x.job_id is not null or x.trips > 0 or x.on_road then 0 else (p_date - x.last_active)::int end,
         array_remove(array[
           case when x.on_road then 'on_road' end,
           case when x.job_id is not null and x.shunting and x.lines = 0 and not x.on_road then 'no_shift_report' end,
           case when x.job_id is not null and x.lines > 0 and x.trips = 0 and not x.on_road then 'allocated_zero_trips' end,
           case when x.job_id is null and x.trips > 0 then 'trips_not_allocated' end,
           case when x.job_id is null and x.trips = 0 and not x.on_road
                 and (x.last_active is null or p_date - x.last_active >= 2) then 'idle' end
         ], null)
  from rows x
  order by x.plate;
end
$$;

-- History shows where a trip left from and when it arrived.
create or replace view public.history_trips with (security_invoker = true) as
select t.id, t.date, t.shift, t.base_id, b.name as base,
       t.truck_id, k.plate as truck, d.id as driver_id, d.full_name as driver, r.plate as trailer,
       c.id as client_id, c.name as client, j.vessel, fp.name as from_place, tp.name as to_place,
       t.trips, t.units, t.unit_type, t.container_no, t.dn_or_gate_pass, t.weight_t, t.remarks,
       (t.allocation_truck_id is not null) as on_allocation,
       p.full_name as entered_by, t.created_at, t.nil_reason,
       t.on_road, t.road_trips, t.road_units, t.road_weight_t, t.started_date, t.started_shift,
       t.arrived_at, t.arrived_by_name
from public.trip_lines t
join public.bases b on b.id = t.base_id
join public.trucks k on k.id = t.truck_id
left join public.allocation_trucks a on a.id = t.allocation_truck_id
left join public.allocation_jobs j on j.id = a.job_id
left join public.drivers d on d.id = a.driver_id
left join public.trailers r on r.id = a.trailer_id
left join public.clients c on c.id = j.client_id
left join public.places fp on fp.id = j.from_place_id
left join public.places tp on tp.id = j.to_place_id
left join public.profiles p on p.id = t.created_by;
