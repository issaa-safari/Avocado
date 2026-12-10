-- Phase 2: save a day's allocation for one base in one transaction, enforcing
-- the business rules on the server:
--   1/2. one active allocation per truck per day (all bases). A truck that is
--        already allocated is refused with "Change of plan? ... Move it?"
--        unless its id is in confirm_moves; then the old row is marked
--        'replaced' (kept for history) and linked to the new row.
--   3.   a driver or trailer can't be on two trucks on the same day.
-- Every write goes through the normal tables, so the audit log records it.
--
-- Payload:
-- {
--   "date": "2026-12-06", "base_id": "mombasa",
--   "confirm_moves": ["<truck uuid>", ...],
--   "jobs": [{
--     "id": "<uuid or null for a new job>", "removed": false,
--     "job_type_id", "status_id", "client_id", "vessel", "cargo_type_id",
--     "from_place_id", "to_place_id", "note",
--     "trucks": [{ "id": "<allocation_trucks uuid or null>", "truck_id", "trailer_id", "driver_id", "remarks" }]
--   }]
-- }
-- Returns { ok: true, job_ids: [...], replaced: n } or
--         { ok: false, errors: [{ job, row, field, code, message, can_move, truck_id }] }

-- "HANANN INVESTMENT COMPANY LTD → NAIVASHA ICD (Mombasa)"
create or replace function app.alloc_label(p_row uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select concat(coalesce(c.name, jt.name, 'another job'),
                case when tp.name is not null then ' → ' || tp.name end,
                ' (' || b.name || ')')
  from public.allocation_trucks t
  join public.allocation_jobs j on j.id = t.job_id
  join public.bases b on b.id = t.base_id
  left join public.clients c on c.id = j.client_id
  left join public.job_types jt on jt.id = j.job_type_id
  left join public.places tp on tp.id = j.to_place_id
  where t.id = p_row
$$;

create or replace function public.save_allocations(p jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid       uuid := auth.uid();
  v_date      date;
  v_base      text := p ->> 'base_id';
  v_moves     uuid[];
  v_errors    jsonb := '[]'::jsonb;
  v_allocated uuid;
  v_cancelled uuid;
  v_job_ids   uuid[];
  v_replaced  int;
  v_new_id    uuid;
  r           record;
begin
  begin
    v_date := (p ->> 'date')::date;
  exception when others then
    v_date := null;
  end;
  if v_uid is null or v_date is null or v_base is null
     or not app.can_write_allocations(v_base, v_date) then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'code', 'forbidden', 'message', 'You can''t change allocations for this base on this date.')));
  end if;

  select coalesce(array_agg(x::uuid), '{}') into v_moves
  from jsonb_array_elements_text(coalesce(p -> 'confirm_moves', '[]'::jsonb)) x;
  select id into v_allocated from public.statuses where name = 'Allocated';
  select id into v_cancelled from public.statuses where name = 'Cancelled';

  -- ---- unpack the payload ---------------------------------------------------
  drop table if exists pg_temp._jobs, pg_temp._rows, pg_temp._out;

  create temp table _jobs on commit drop as
  select (j.ord - 1)::int                                  as ji,
         nullif(j.v ->> 'id', '')::uuid                    as id,
         coalesce((j.v ->> 'removed')::boolean, false)     as removed,
         nullif(j.v ->> 'job_type_id', '')::uuid           as job_type_id,
         nullif(j.v ->> 'status_id', '')::uuid             as status_id,
         nullif(j.v ->> 'client_id', '')::uuid             as client_id,
         nullif(trim(j.v ->> 'vessel'), '')                as vessel,
         nullif(j.v ->> 'cargo_type_id', '')::uuid         as cargo_type_id,
         nullif(j.v ->> 'from_place_id', '')::uuid         as from_place_id,
         nullif(j.v ->> 'to_place_id', '')::uuid           as to_place_id,
         nullif(trim(j.v ->> 'note'), '')                  as note,
         coalesce(j.v -> 'trucks', '[]'::jsonb)            as trucks
  from jsonb_array_elements(coalesce(p -> 'jobs', '[]'::jsonb)) with ordinality j(v, ord);

  create temp table _rows on commit drop as
  select j.ji,
         (t.ord - 1)::int                                  as ti,
         nullif(t.v ->> 'id', '')::uuid                    as id,
         nullif(t.v ->> 'truck_id', '')::uuid              as truck_id,
         nullif(t.v ->> 'trailer_id', '')::uuid            as trailer_id,
         nullif(t.v ->> 'driver_id', '')::uuid             as driver_id,
         nullif(trim(t.v ->> 'remarks'), '')               as remarks,
         'new'::text                                       as kind,   -- new | kept | swap
         null::uuid                                        as new_id
  from pg_temp._jobs j
  cross join lateral jsonb_array_elements(j.trucks) with ordinality t(v, ord)
  where not j.removed;

  -- rows that will be marked 'replaced'
  create temp table _out (id uuid primary key, truck_id uuid) on commit drop;

  -- ---- structural checks -----------------------------------------------------
  for r in
    select j.ji from pg_temp._jobs j
    where j.id is not null
      and not exists (select 1 from public.allocation_jobs a
                      where a.id = j.id and a.date = v_date and a.base_id = v_base)
  loop
    v_errors := v_errors || jsonb_build_object('job', r.ji, 'field', 'job', 'code', 'job_not_found',
      'message', 'This job was changed or removed by someone else. Reload the page.');
  end loop;

  for r in
    select x.ji, x.ti from pg_temp._rows x join pg_temp._jobs j on j.ji = x.ji
    where x.id is not null
      and not exists (select 1 from public.allocation_trucks a
                      where a.id = x.id and a.job_id = j.id and a.status = 'active')
  loop
    v_errors := v_errors || jsonb_build_object('job', r.ji, 'row', r.ti, 'field', 'truck', 'code', 'row_stale',
      'message', 'This truck line was changed by someone else. Reload the page.');
  end loop;

  for r in select j.ji from pg_temp._jobs j where not j.removed and j.job_type_id is null loop
    v_errors := v_errors || jsonb_build_object('job', r.ji, 'field', 'job_type', 'code', 'required',
      'message', 'Choose the job type.');
  end loop;

  for r in select x.ji, x.ti from pg_temp._rows x where x.truck_id is null loop
    v_errors := v_errors || jsonb_build_object('job', r.ji, 'row', r.ti, 'field', 'truck', 'code', 'required',
      'message', 'Choose a truck.');
  end loop;

  if jsonb_array_length(v_errors) > 0 then
    return jsonb_build_object('ok', false, 'errors', v_errors);
  end if;

  -- ---- the same truck / driver / trailer twice in this allocation -------------
  for r in
    select x.ji, x.ti, k.plate from pg_temp._rows x join public.trucks k on k.id = x.truck_id
    where exists (select 1 from pg_temp._rows y where y.truck_id = x.truck_id and (y.ji, y.ti) < (x.ji, x.ti))
  loop
    v_errors := v_errors || jsonb_build_object('job', r.ji, 'row', r.ti, 'field', 'truck', 'code', 'duplicate',
      'message', r.plate || ' is twice on this allocation.');
  end loop;
  for r in
    select x.ji, x.ti, d.full_name from pg_temp._rows x join public.drivers d on d.id = x.driver_id
    where exists (select 1 from pg_temp._rows y where y.driver_id = x.driver_id and (y.ji, y.ti) < (x.ji, x.ti))
  loop
    v_errors := v_errors || jsonb_build_object('job', r.ji, 'row', r.ti, 'field', 'driver', 'code', 'duplicate',
      'message', r.full_name || ' is on two trucks in this allocation.');
  end loop;
  for r in
    select x.ji, x.ti, t.plate from pg_temp._rows x join public.trailers t on t.id = x.trailer_id
    where exists (select 1 from pg_temp._rows y where y.trailer_id = x.trailer_id and (y.ji, y.ti) < (x.ji, x.ti))
  loop
    v_errors := v_errors || jsonb_build_object('job', r.ji, 'row', r.ti, 'field', 'trailer', 'code', 'duplicate',
      'message', 'Trailer ' || r.plate || ' is on two trucks in this allocation.');
  end loop;

  if jsonb_array_length(v_errors) > 0 then
    return jsonb_build_object('ok', false, 'errors', v_errors);
  end if;

  -- ---- what changes ----------------------------------------------------------
  -- existing lines: same truck = kept (edited in place); other truck = swap (old line replaced)
  update pg_temp._rows x
     set kind = case when a.truck_id = x.truck_id then 'kept' else 'swap' end
    from public.allocation_trucks a
   where a.id = x.id;

  -- lines removed from an existing job, all lines of removed jobs, old lines of swaps
  insert into pg_temp._out (id, truck_id)
  select a.id, a.truck_id
  from public.allocation_trucks a
  join pg_temp._jobs j on j.id = a.job_id
  where a.status = 'active'
    and (j.removed
         or not exists (select 1 from pg_temp._rows x where x.id = a.id and x.kind = 'kept'))
  on conflict do nothing;

  -- Rule 1/2: is the truck already active somewhere else today?
  for r in
    select x.ji, x.ti, x.truck_id, k.plate, a.id as busy_id
    from pg_temp._rows x
    join public.trucks k on k.id = x.truck_id
    join public.allocation_trucks a
      on a.truck_id = x.truck_id and a.date = v_date and a.status = 'active'
    where x.kind in ('new', 'swap')
      and not exists (select 1 from pg_temp._out o where o.id = a.id)
  loop
    if r.truck_id = any (v_moves) then
      insert into pg_temp._out (id, truck_id) values (r.busy_id, r.truck_id) on conflict do nothing;
    else
      v_errors := v_errors || jsonb_build_object('job', r.ji, 'row', r.ti, 'field', 'truck', 'code', 'truck_busy',
        'can_move', true, 'truck_id', r.truck_id,
        'message', 'Change of plan? ' || r.plate || ' is already on ' || app.alloc_label(r.busy_id) || '. Move it?');
    end if;
  end loop;

  -- Rule 3: driver / trailer already on another truck that stays allocated today
  for r in
    select x.ji, x.ti, d.full_name, k.plate, a.id as busy_id
    from pg_temp._rows x
    join public.drivers d on d.id = x.driver_id
    join public.allocation_trucks a
      on a.driver_id = x.driver_id and a.date = v_date and a.status = 'active'
    join public.trucks k on k.id = a.truck_id
    where not exists (select 1 from pg_temp._out o where o.id = a.id)
      and not exists (select 1 from pg_temp._rows y where y.id = a.id and y.kind = 'kept')
  loop
    v_errors := v_errors || jsonb_build_object('job', r.ji, 'row', r.ti, 'field', 'driver', 'code', 'driver_busy',
      'message', r.full_name || ' is already driving ' || r.plate || ' on ' || app.alloc_label(r.busy_id) || '.');
  end loop;

  for r in
    select x.ji, x.ti, t.plate as trailer, k.plate, a.id as busy_id
    from pg_temp._rows x
    join public.trailers t on t.id = x.trailer_id
    join public.allocation_trucks a
      on a.trailer_id = x.trailer_id and a.date = v_date and a.status = 'active'
    join public.trucks k on k.id = a.truck_id
    where not exists (select 1 from pg_temp._out o where o.id = a.id)
      and not exists (select 1 from pg_temp._rows y where y.id = a.id and y.kind = 'kept')
  loop
    v_errors := v_errors || jsonb_build_object('job', r.ji, 'row', r.ti, 'field', 'trailer', 'code', 'trailer_busy',
      'message', 'Trailer ' || r.trailer || ' is already on ' || r.plate || ' (' || app.alloc_label(r.busy_id) || ').');
  end loop;

  if jsonb_array_length(v_errors) > 0 then
    return jsonb_build_object('ok', false, 'errors', v_errors);
  end if;

  -- ---- write -----------------------------------------------------------------
  begin
    -- free trucks / drivers / trailers first
    update public.allocation_trucks a
       set status = 'replaced', replaced_at = now(), replaced_by = v_uid
     where a.id in (select o.id from pg_temp._out o);
    get diagnostics v_replaced = row_count;

    -- jobs
    update public.allocation_jobs a set status_id = v_cancelled
      from pg_temp._jobs j where j.id = a.id and j.removed;

    update public.allocation_jobs a
       set job_type_id = j.job_type_id, status_id = coalesce(j.status_id, a.status_id, v_allocated),
           client_id = j.client_id, vessel = j.vessel, cargo_type_id = j.cargo_type_id,
           from_place_id = j.from_place_id, to_place_id = j.to_place_id, note = j.note
      from pg_temp._jobs j
     where j.id = a.id and not j.removed;

    for r in select * from pg_temp._jobs j where j.id is null and not j.removed order by j.ji loop
      insert into public.allocation_jobs (date, base_id, job_type_id, status_id, client_id, vessel,
                                          cargo_type_id, from_place_id, to_place_id, note)
      values (v_date, v_base, r.job_type_id, coalesce(r.status_id, v_allocated), r.client_id, r.vessel,
              r.cargo_type_id, r.from_place_id, r.to_place_id, r.note)
      returning id into v_new_id;
      update pg_temp._jobs set id = v_new_id where ji = r.ji;
    end loop;

    -- kept lines: clear changed drivers/trailers first so two lines can swap them
    update public.allocation_trucks a
       set driver_id  = case when a.driver_id  is distinct from x.driver_id  then null else a.driver_id end,
           trailer_id = case when a.trailer_id is distinct from x.trailer_id then null else a.trailer_id end
      from pg_temp._rows x
     where x.id = a.id and x.kind = 'kept'
       and (a.driver_id is distinct from x.driver_id or a.trailer_id is distinct from x.trailer_id);
    update public.allocation_trucks a
       set driver_id = x.driver_id, trailer_id = x.trailer_id, remarks = x.remarks
      from pg_temp._rows x
     where x.id = a.id and x.kind = 'kept';

    -- new lines (and the new side of swaps)
    for r in
      select x.ji, x.ti, x.id as old_id, x.truck_id, x.trailer_id, x.driver_id, x.remarks, j.id as job_id
      from pg_temp._rows x join pg_temp._jobs j on j.ji = x.ji
      where x.kind in ('new', 'swap')
      order by x.ji, x.ti
    loop
      insert into public.allocation_trucks (job_id, truck_id, trailer_id, driver_id, remarks)
      values (r.job_id, r.truck_id, r.trailer_id, r.driver_id, r.remarks)
      returning id into v_new_id;
      update pg_temp._rows set new_id = v_new_id where ji = r.ji and ti = r.ti;
      -- link the replaced line: the swapped-out line, or the same truck moved from elsewhere
      update public.allocation_trucks a set replaced_by_row = v_new_id
       where a.id in (select o.id from pg_temp._out o where o.truck_id = r.truck_id)
          or a.id = r.old_id;
    end loop;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'code', 'conflict',
      'message', 'Someone else changed the allocation at the same time. Reload the page and try again.')));
  end;

  select array_agg(j.id order by j.ji) into v_job_ids from pg_temp._jobs j;
  return jsonb_build_object('ok', true, 'job_ids', to_jsonb(v_job_ids), 'replaced', v_replaced);
end
$$;

revoke all on function public.save_allocations(jsonb) from public, anon;
grant execute on function public.save_allocations(jsonb) to authenticated;
revoke all on function app.alloc_label(uuid) from public;
grant execute on function app.alloc_label(uuid) to authenticated;
