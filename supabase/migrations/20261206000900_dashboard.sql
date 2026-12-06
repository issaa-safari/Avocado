-- Phase 5: dashboard, trends and the master data merge.
-- Admins and managers only (staff see today / yesterday on their own screens).

create or replace function app.require_read_all() returns void
language plpgsql stable set search_path = ''
as $$
begin
  if not app.can_read_all() then
    raise exception 'Only admins and managers can see the dashboard.' using errcode = '42501';
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- Fleet status for one day: every truck, its allocation (any base), trips and flags.
--   no_shift_report      allocated to a shunting job, no shift report line that day
--   allocated_zero_trips allocated, reported, but 0 trips (NIL)
--   trips_not_allocated  trips reported but no active allocation that day
--   idle                 no allocation and no trips for 2+ days (today included)
-- p_base filters on the truck's base or the base it was allocated to.
-- ---------------------------------------------------------------------------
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
    select a.truck_id, a.base_id, a.job_id, a.driver_id, a.trailer_id
    from public.allocation_trucks a
    join public.allocation_jobs j on j.id = a.job_id
    left join public.statuses s on s.id = j.status_id
    where a.date = p_date and a.status = 'active' and coalesce(s.name, '') <> 'Cancelled'
  ),
  trip as (
    select t.truck_id, sum(t.trips)::int trips, sum(t.units) units, max(t.unit_type) unit_type,
           count(*)::int lines, array_agg(distinct t.shift order by t.shift) shifts
    from public.trip_lines t where t.date = p_date group by t.truck_id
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
           greatest(la.d, lt.d) last_active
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
    where k.merged_into_id is null
      and (k.active or al.truck_id is not null or tr.truck_id is not null)
      and (p_base is null or k.base_id = p_base or al.base_id = p_base)
  )
  select x.id, x.plate, x.kbase, x.abase, x.ownership,
         x.job_id, x.jt, x.shunting, x.client, x.vessel, x.fp, x.tp, x.st, x.driver, x.trailer,
         x.trips, x.units, x.unit_type, x.lines, coalesce(x.shifts, '{}'),
         x.last_active,
         case when x.job_id is not null or x.trips > 0 then 0 else (p_date - x.last_active)::int end,
         array_remove(array[
           case when x.job_id is not null and x.shunting and x.lines = 0 then 'no_shift_report' end,
           case when x.job_id is not null and x.lines > 0 and x.trips = 0 then 'allocated_zero_trips' end,
           case when x.job_id is null and x.trips > 0 then 'trips_not_allocated' end,
           case when x.job_id is null and x.trips = 0
                 and (x.last_active is null or p_date - x.last_active >= 2) then 'idle' end
         ], null)
  from rows x
  order by x.plate;
end
$$;

-- ---------------------------------------------------------------------------
-- Trends between two dates (at most 92 days): per day, per truck, per client.
-- ---------------------------------------------------------------------------
create or replace function public.dashboard_trends(p_from date, p_to date, p_base text default null)
returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  v jsonb;
begin
  perform app.require_read_all();
  if p_to < p_from or p_to - p_from > 92 then
    raise exception 'Choose up to 3 months.' using errcode = '22023';
  end if;
  with days as (select generate_series(p_from, p_to, interval '1 day')::date d),
  fleet as (
    select k.id from public.trucks k
    where k.active and k.merged_into_id is null and (p_base is null or k.base_id = p_base)
  ),
  alloc as (
    select a.date, a.truck_id, a.status from public.allocation_trucks a
    where a.date between p_from and p_to and (p_base is null or a.base_id = p_base)
  ),
  trip as (
    select t.date, t.truck_id, t.trips, t.allocation_truck_id from public.trip_lines t
    where t.date between p_from and p_to and (p_base is null or t.base_id = p_base)
  ),
  per_day as (
    select d.d,
           coalesce((select sum(t.trips) from trip t where t.date = d.d), 0)::int trips,
           (select count(distinct a.truck_id) from alloc a where a.date = d.d and a.status = 'active')::int allocated,
           (select count(distinct t.truck_id) from trip t where t.date = d.d and t.trips > 0)::int working,
           (select count(*) from alloc a where a.date = d.d and a.status = 'replaced')::int replaced,
           (select count(*) from fleet f
             where not exists (select 1 from alloc a where a.truck_id = f.id and a.date = d.d and a.status = 'active')
               and not exists (select 1 from trip t where t.truck_id = f.id and t.date = d.d and t.trips > 0))::int idle
    from days d
  ),
  per_truck as (
    select k.plate, sum(t.trips)::int trips, count(distinct t.date)::int days
    from trip t join public.trucks k on k.id = t.truck_id
    group by k.plate having sum(t.trips) > 0
  ),
  per_client as (
    select coalesce(c.name, 'Not on allocation') client, sum(t.trips)::int trips
    from trip t
    left join public.allocation_trucks a on a.id = t.allocation_truck_id
    left join public.allocation_jobs j on j.id = a.job_id
    left join public.clients c on c.id = j.client_id
    group by 1 having sum(t.trips) > 0
  )
  select jsonb_build_object(
    'days', (select coalesce(jsonb_agg(jsonb_build_object('date', d, 'trips', trips, 'allocated', allocated,
                                                          'working', working, 'replaced', replaced, 'idle', idle) order by d), '[]') from per_day),
    'trucks', (select coalesce(jsonb_agg(jsonb_build_object('plate', plate, 'trips', trips, 'days', days) order by trips desc, plate), '[]') from per_truck),
    'clients', (select coalesce(jsonb_agg(jsonb_build_object('client', client, 'trips', trips) order by trips desc, client), '[]') from per_client)
  ) into v;
  return v;
end
$$;

-- ---------------------------------------------------------------------------
-- Merge a duplicate master-data value into the right one (admin only), e.g.
-- driver "Charles Lenjo" -> "Charles Lejo". Every reference moves to the kept
-- value; the duplicate is kept (inactive, merged_into_id set) so history and
-- the audit log still make sense.
-- ---------------------------------------------------------------------------
create or replace function public.merge_master(p_kind text, p_from uuid, p_into uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_table text;
  v_moved int := 0;
  n int;
  v_clash text;
begin
  if not app.is_admin() then
    return jsonb_build_object('ok', false, 'error', 'Only admins can merge.');
  end if;
  v_table := case p_kind
    when 'truck' then 'trucks' when 'trailer' then 'trailers' when 'driver' then 'drivers'
    when 'client' then 'clients' when 'place' then 'places' when 'cargo_type' then 'cargo_types' end;
  if v_table is null then
    return jsonb_build_object('ok', false, 'error', 'Unknown list.');
  end if;
  if p_from is null or p_into is null or p_from = p_into then
    return jsonb_build_object('ok', false, 'error', 'Choose two different values.');
  end if;
  execute format('select count(*) from public.%I where id in ($1, $2) and merged_into_id is null', v_table)
    into n using p_from, p_into;
  if n <> 2 then
    return jsonb_build_object('ok', false, 'error', 'One of them was already merged or deleted. Reload the page.');
  end if;

  -- trucks / drivers / trailers: both on an active allocation the same day can't become one
  if p_kind in ('truck', 'driver', 'trailer') then
    execute format(
      'select string_agg(distinct to_char(a.date, ''DD/MM/YYYY''), '', '')
         from public.allocation_trucks a join public.allocation_trucks b
           on a.date = b.date and a.status = ''active'' and b.status = ''active''
        where a.%1$I = $1 and b.%1$I = $2',
      p_kind || '_id') into v_clash using p_from, p_into;
    if v_clash is not null then
      return jsonb_build_object('ok', false, 'error',
        'Both are on the allocation on ' || v_clash || '. Fix those days first, then merge.');
    end if;
  end if;

  if p_kind = 'truck' then
    update public.allocation_trucks set truck_id = p_into where truck_id = p_from;
    get diagnostics n = row_count; v_moved := v_moved + n;
    update public.trip_lines set truck_id = p_into where truck_id = p_from;
    get diagnostics n = row_count; v_moved := v_moved + n;
    update public.trucks k set
      usual_driver_id = coalesce(k.usual_driver_id, f.usual_driver_id),
      usual_trailer_id = coalesce(k.usual_trailer_id, f.usual_trailer_id)
      from public.trucks f where f.id = p_from and k.id = p_into;
  elsif p_kind = 'driver' then
    update public.allocation_trucks set driver_id = p_into where driver_id = p_from;
    get diagnostics n = row_count; v_moved := v_moved + n;
    update public.trucks set usual_driver_id = p_into where usual_driver_id = p_from;
    get diagnostics n = row_count; v_moved := v_moved + n;
  elsif p_kind = 'trailer' then
    update public.allocation_trucks set trailer_id = p_into where trailer_id = p_from;
    get diagnostics n = row_count; v_moved := v_moved + n;
    update public.trucks set usual_trailer_id = p_into where usual_trailer_id = p_from;
    get diagnostics n = row_count; v_moved := v_moved + n;
  elsif p_kind = 'client' then
    update public.allocation_jobs set client_id = p_into where client_id = p_from;
    get diagnostics n = row_count; v_moved := v_moved + n;
  elsif p_kind = 'place' then
    update public.allocation_jobs set from_place_id = p_into where from_place_id = p_from;
    get diagnostics n = row_count; v_moved := v_moved + n;
    update public.allocation_jobs set to_place_id = p_into where to_place_id = p_from;
    get diagnostics n = row_count; v_moved := v_moved + n;
  elsif p_kind = 'cargo_type' then
    update public.allocation_jobs set cargo_type_id = p_into where cargo_type_id = p_from;
    get diagnostics n = row_count; v_moved := v_moved + n;
  end if;

  -- anything merged into the duplicate earlier now points at the kept value
  execute format('update public.%I set merged_into_id = $2 where merged_into_id = $1', v_table) using p_from, p_into;
  execute format('update public.%I set merged_into_id = $2, active = false, added_by_staff = false where id = $1', v_table)
    using p_from, p_into;
  return jsonb_build_object('ok', true, 'moved', v_moved);
exception when unique_violation then
  return jsonb_build_object('ok', false, 'error', 'Both are used on the same day somewhere. Fix that day first, then merge.');
end
$$;

revoke all on function public.fleet_status(date, text) from public, anon;
revoke all on function public.dashboard_trends(date, date, text) from public, anon;
revoke all on function public.merge_master(text, uuid, uuid) from public, anon;
grant execute on function public.fleet_status(date, text) to authenticated;
grant execute on function public.dashboard_trends(date, date, text) to authenticated;
grant execute on function public.merge_master(text, uuid, uuid) to authenticated;

-- history search: DN / container / remarks
create index if not exists trip_lines_date_idx on public.trip_lines (date);
create index if not exists allocation_trucks_date_idx on public.allocation_trucks (date);

-- ---------------------------------------------------------------------------
-- History search and export: one row per trip line / per allocated truck, with
-- names instead of ids. security_invoker, so each user's RLS applies as usual.
-- ---------------------------------------------------------------------------
create or replace view public.history_trips with (security_invoker = true) as
select t.id, t.date, t.shift, t.base_id, b.name as base,
       t.truck_id, k.plate as truck, d.id as driver_id, d.full_name as driver, r.plate as trailer,
       c.id as client_id, c.name as client, j.vessel, fp.name as from_place, tp.name as to_place,
       t.trips, t.units, t.unit_type, t.container_no, t.dn_or_gate_pass, t.weight_t, t.remarks,
       (t.allocation_truck_id is not null) as on_allocation,
       p.full_name as entered_by, t.created_at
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

create or replace view public.history_allocations with (security_invoker = true) as
select a.id, a.date, a.base_id, b.name as base,
       a.truck_id, k.plate as truck, d.id as driver_id, d.full_name as driver, r.plate as trailer,
       jt.name as job_type, c.id as client_id, c.name as client, j.vessel, ct.name as cargo,
       fp.name as from_place, tp.name as to_place, s.name as job_status,
       a.status as plan, a.replaced_at, a.remarks, j.note,
       p.full_name as entered_by, a.created_at
from public.allocation_trucks a
join public.allocation_jobs j on j.id = a.job_id
join public.bases b on b.id = a.base_id
join public.trucks k on k.id = a.truck_id
left join public.job_types jt on jt.id = j.job_type_id
left join public.drivers d on d.id = a.driver_id
left join public.trailers r on r.id = a.trailer_id
left join public.clients c on c.id = j.client_id
left join public.cargo_types ct on ct.id = j.cargo_type_id
left join public.places fp on fp.id = j.from_place_id
left join public.places tp on tp.id = j.to_place_id
left join public.statuses s on s.id = j.status_id
left join public.profiles p on p.id = a.created_by;

revoke all on public.history_trips, public.history_allocations from public, anon;
grant select on public.history_trips, public.history_allocations to authenticated;
