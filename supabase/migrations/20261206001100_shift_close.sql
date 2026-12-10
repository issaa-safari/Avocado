-- Phase 5b: closing a shift report, and why a truck didn't work (NIL).
--
--   shift_reports.closed_at / closed_by: Close shift locks the report once every allocated truck
--     has trips or a NIL reason. A dispatcher (own base) or admin can reopen it with a reason.
--   trip_lines.nil_reason: breakdown, no_cargo, waiting, driver_absent, other (+ remarks).
--     Required on new NIL lines; older lines may have none.

alter table public.shift_reports
  add column closed_at     timestamptz,
  add column closed_by     uuid,
  add column closed_by_name   text,
  add column reopened_at   timestamptz,
  add column reopened_by   uuid,
  add column reopened_by_name text,
  add column reopen_reason text;

alter table public.trip_lines add column nil_reason text
  check (nil_reason in ('breakdown', 'no_cargo', 'waiting', 'driver_absent', 'other'));

-- save_trip_lines: as before, plus nil_reason per line, and refuses a closed shift report.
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

  -- Rule 9: the truck's active allocation that day at this base (if any)
  select a.id, j.client_id into v_alloc, v_client
  from public.allocation_trucks a join public.allocation_jobs j on j.id = a.job_id
  where a.truck_id = v_truck and a.date = v_date and a.base_id = v_base and a.status = 'active'
  limit 1;

  select coalesce(array_agg(app.normalize_ref(x)), '{}') into v_confirm
  from jsonb_array_elements_text(coalesce(p -> 'confirm_containers', '[]'::jsonb)) x;

  select r2.id into v_report from public.shift_reports r2
  where r2.date = v_date and r2.shift = v_shift and r2.base_id = v_base;

  if exists (select 1 from public.shift_reports r2 where r2.id = v_report and r2.closed_at is not null) then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'code', 'closed',
      'message', 'This shift report is closed. Ask the dispatcher to reopen it to make changes.')));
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
  for r in select * from pg_temp._lines x
           where x.trips = 0 and coalesce(x.units, 0) = 0 and x.nil_reason is null loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'nil_reason', 'code', 'required',
      'message', 'NIL: say why the truck didn''t work.');
  end loop;
  for r in select * from pg_temp._lines x where x.nil_reason = 'other' and x.remarks is null loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'remarks', 'code', 'required',
      'message', 'Type the reason in Remarks.');
  end loop;
  update pg_temp._lines x set nil_reason = null where x.trips > 0 or coalesce(x.units, 0) > 0;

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

    update public.trip_lines t
       set trips = x.trips, units = x.units, unit_type = x.unit_type, container_no = x.container_no,
           dn_or_gate_pass = x.dn, weight_t = x.weight_t, remarks = x.remarks, nil_reason = x.nil_reason,
           allocation_truck_id = v_alloc
      from pg_temp._lines x
     where x.id = t.id;

    v_ids := '{}';
    for r in select * from pg_temp._lines x order by x.li loop
      if r.id is null then
        insert into public.trip_lines (shift_report_id, truck_id, allocation_truck_id, trips, units, unit_type,
                                       container_no, dn_or_gate_pass, weight_t, remarks, nil_reason, created_at)
        values (v_report, v_truck, v_alloc, r.trips, r.units, r.unit_type,
                r.container_no, r.dn, r.weight_t, r.remarks, r.nil_reason, clock_timestamp())  -- keeps the lines in order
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

-- Allocated trucks of a day and base that have no line in this shift report yet.
create or replace function app.unreported_trucks(p_date date, p_base text, p_shift text) returns text[]
language sql stable security definer set search_path = ''
as $$
  select coalesce(array_agg(k.plate order by k.plate), '{}')
  from public.allocation_trucks a
  join public.allocation_jobs j on j.id = a.job_id
  join public.trucks k on k.id = a.truck_id
  left join public.statuses s on s.id = j.status_id
  where a.date = p_date and a.base_id = p_base and a.status = 'active' and coalesce(s.name, '') <> 'Cancelled'
    and not exists (select 1 from public.trip_lines t
                     where t.truck_id = a.truck_id and t.date = p_date and t.base_id = p_base and t.shift = p_shift)
$$;

create or replace function public.close_shift(p_date date, p_base text, p_shift text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_missing text[];
  v_id      uuid;
begin
  if not app.can_write_shift(p_base, p_date) then
    return jsonb_build_object('ok', false, 'error', 'You can''t close shift reports for this base on this date.');
  end if;
  if p_shift is null or p_shift not in ('1st', '2nd', '3rd', 'Day', 'Night') then
    return jsonb_build_object('ok', false, 'error', 'Choose the shift.');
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

create or replace function public.reopen_shift(p_date date, p_base text, p_shift text, p_reason text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
begin
  -- the dispatcher of the base (yesterday .. tomorrow) or an admin; not a clerk
  if not app.can_write_allocations(p_base, p_date) then
    return jsonb_build_object('ok', false, 'error', 'Only the dispatcher or an admin can reopen a shift report.');
  end if;
  if nullif(trim(p_reason), '') is null then
    return jsonb_build_object('ok', false, 'error', 'Say why it is being reopened.');
  end if;
  update public.shift_reports r
     set closed_at = null, closed_by = null, closed_by_name = null, reopened_at = now(), reopened_by = auth.uid(),
         reopened_by_name = (select p.full_name from public.profiles p where p.id = auth.uid()), reopen_reason = trim(p_reason)
   where r.date = p_date and r.shift = p_shift and r.base_id = p_base and r.closed_at is not null
  returning r.id into v_id;
  if v_id is null then
    return jsonb_build_object('ok', false, 'error', 'This shift report isn''t closed.');
  end if;
  return jsonb_build_object('ok', true);
end
$$;

revoke all on function public.close_shift(date, text, text) from public, anon;
revoke all on function public.reopen_shift(date, text, text, text) from public, anon;
grant execute on function public.close_shift(date, text, text) to authenticated;
grant execute on function public.reopen_shift(date, text, text, text) to authenticated;
revoke all on function app.unreported_trucks(date, text, text) from public;
grant execute on function app.unreported_trucks(date, text, text) to authenticated;

-- history: why a truck didn't work
create or replace view public.history_trips with (security_invoker = true) as
select t.id, t.date, t.shift, t.base_id, b.name as base,
       t.truck_id, k.plate as truck, d.id as driver_id, d.full_name as driver, r.plate as trailer,
       c.id as client_id, c.name as client, j.vessel, fp.name as from_place, tp.name as to_place,
       t.trips, t.units, t.unit_type, t.container_no, t.dn_or_gate_pass, t.weight_t, t.remarks,
       (t.allocation_truck_id is not null) as on_allocation,
       p.full_name as entered_by, t.created_at, t.nil_reason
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
