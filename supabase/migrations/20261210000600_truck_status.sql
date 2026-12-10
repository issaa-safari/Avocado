-- Each truck on a job has its own status. Some of a job's trucks have arrived while one is still on the way:
-- the job's status is the default for all its trucks, and a truck can differ (e.g. job On Way, KDX565S Arrived).

alter table public.allocation_trucks add column truck_status_id uuid references public.statuses (id);
comment on column public.allocation_trucks.truck_status_id is 'The truck''s own status; null = its job''s status.';

-- New status 'Arrived', between On Way and Offloaded (on databases that already have the list; seed.sql has it too).
update public.statuses s set sort_order = s.sort_order + 1
 where s.sort_order >= 4
   and exists (select 1 from public.statuses o where o.name = 'On Way')
   and not exists (select 1 from public.statuses a where app.normalize_name(a.name) = app.normalize_name('Arrived'));
insert into public.statuses (name, sort_order)
select 'Arrived', 4
 where exists (select 1 from public.statuses o where o.name = 'On Way')
   and not exists (select 1 from public.statuses a where app.normalize_name(a.name) = app.normalize_name('Arrived'));

-- Save: each truck line may carry its own status_id.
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
  v_reasons   jsonb := coalesce(p -> 'reasons', '{}'::jsonb);
  v_existing  boolean;
  v_slot      text := coalesce(nullif(p ->> 'slot', ''), 'day');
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

  if v_slot not in ('day', '1st', '2nd', '3rd') then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'field', 'slot', 'code', 'invalid', 'message', 'Choose Whole day, 1st, 2nd or 3rd shift.')));
  end if;
  if v_slot <> 'day' and not app.base_has_shifts(v_base) then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'field', 'slot', 'code', 'no_shifts', 'message', 'Shift allocations are only for Mombasa. Use Whole day.')));
  end if;

  select coalesce(array_agg(x::uuid), '{}') into v_moves
  from jsonb_array_elements_text(coalesce(p -> 'confirm_moves', '[]'::jsonb)) x;
  select id into v_allocated from public.statuses where name = 'Allocated';
  select id into v_cancelled from public.statuses where name = 'Cancelled';
  -- an allocation that was saved before: changes to it need a reason
  select exists (select 1 from public.allocation_jobs a
                  where a.date = v_date and a.base_id = v_base and a.slot = v_slot
                    and a.status_id is distinct from v_cancelled)
    into v_existing;

  -- ---- unpack the payload ---------------------------------------------------
  drop table if exists pg_temp._jobs, pg_temp._rows, pg_temp._out, pg_temp._chg;

  create temp table _jobs on commit drop as
  select (j.ord - 1)::int                                  as ji,
         nullif(j.v ->> 'id', '')::uuid                    as id,
         coalesce((j.v ->> 'removed')::boolean, false)     as removed,
         nullif(j.v ->> 'id', '') is null                  as is_new,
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
         nullif(t.v ->> 'status_id', '')::uuid             as status_id,   -- the truck's own status; null = the job's
         'new'::text                                       as kind,   -- new | kept | swap
         null::uuid                                        as new_id
  from pg_temp._jobs j
  cross join lateral jsonb_array_elements(j.trucks) with ordinality t(v, ord)
  where not j.removed;

  -- rows that will be marked 'replaced'
  create temp table _out (id uuid primary key, truck_id uuid) on commit drop;

  -- changes to the saved allocation, for the change log (and their reasons)
  create temp table _chg (
    job_id uuid, ji int, ti int, line_id uuid, kind text, detail text,
    rkey text,          -- key into p.reasons; null = no reason needed
    reason text, note text
  ) on commit drop;

  -- ---- structural checks -----------------------------------------------------
  for r in
    select j.ji from pg_temp._jobs j
    where j.id is not null
      and not exists (select 1 from public.allocation_jobs a
                      where a.id = j.id and a.date = v_date and a.base_id = v_base and a.slot = v_slot)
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

  for r in select x.ji, x.ti from pg_temp._rows x
           where x.status_id is not null
             and not exists (select 1 from public.statuses s
                              where s.id = x.status_id and s.active and not s.system_only and s.id <> v_cancelled) loop
    v_errors := v_errors || jsonb_build_object('job', r.ji, 'row', r.ti, 'field', 'status', 'code', 'invalid',
      'message', 'Choose a status from the list (to take a truck off, remove it).');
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
     and (a.base_id <> v_base or a.slot = v_slot)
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
     and (a.base_id <> v_base or a.slot = v_slot)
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
     and (a.base_id <> v_base or a.slot = v_slot)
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

  -- ---- what changed, and why (rule: changing a saved allocation needs a reason) ----
  -- jobs cancelled (removed, or status set to Cancelled)
  insert into pg_temp._chg (job_id, ji, kind, detail, rkey)
  select j.id, j.ji, 'job_cancelled', 'Job cancelled', 'job:' || j.id
  from pg_temp._jobs j join public.allocation_jobs a on a.id = j.id
  where a.status_id is distinct from v_cancelled
    and (j.removed or j.status_id = v_cancelled);

  -- status changes
  insert into pg_temp._chg (job_id, ji, kind, detail)
  select j.id, j.ji, 'status_changed',
         'Status: ' || coalesce(so.name, '—') || ' → ' || sn.name
  from pg_temp._jobs j
  join public.allocation_jobs a on a.id = j.id
  left join public.statuses so on so.id = a.status_id
  join public.statuses sn on sn.id = j.status_id
  where not j.removed and j.status_id is distinct from a.status_id and j.status_id <> v_cancelled;

  -- truck lines leaving a job that stays (removed, replaced or moved to another job here)
  insert into pg_temp._chg (job_id, ji, ti, line_id, kind, detail, rkey)
  select a.job_id, j.ji, x.ti, a.id,
         case when x.id is not null then 'truck_replaced'
              when y.truck_id is not null then 'truck_moved'
              else 'truck_removed' end,
         case when x.id is not null then k.plate || ' replaced by ' || nk.plate
              when y.truck_id is not null then k.plate || ' moved to another job'
              else k.plate || ' taken off the job' end,
         case when y.truck_id is not null and x.id is null then null else a.id::text end
  from public.allocation_trucks a
  join pg_temp._jobs j on j.id = a.job_id and not j.removed and j.status_id is distinct from v_cancelled
  join public.trucks k on k.id = a.truck_id
  left join pg_temp._rows x on x.id = a.id and x.kind = 'swap'
  left join public.trucks nk on nk.id = x.truck_id
  left join lateral (select y.truck_id from pg_temp._rows y
                      where y.truck_id = a.truck_id and y.kind in ('new', 'swap') limit 1) y on true
  where a.id in (select o.id from pg_temp._out o);

  -- trucks moved here from a job that isn't in this save (another base or job): reason = moved
  insert into pg_temp._chg (job_id, line_id, kind, detail, reason)
  select a.job_id, a.id, 'truck_moved', k.plate || ' moved to ' || app.alloc_label(a.id), 'moved'
  from public.allocation_trucks a
  join public.trucks k on k.id = a.truck_id
  where a.id in (select o.id from pg_temp._out o)
    and not exists (select 1 from pg_temp._jobs j where j.id = a.job_id);

  -- driver / trailer changed on a truck that stays
  insert into pg_temp._chg (job_id, ji, ti, line_id, kind, detail, rkey)
  select a.job_id, x.ji, x.ti, a.id, 'driver_changed',
         k.plate || ': driver ' || coalesce(od.full_name, 'none') || ' → ' || coalesce(nd.full_name, 'none'),
         a.id::text
  from pg_temp._rows x
  join public.allocation_trucks a on a.id = x.id
  join public.trucks k on k.id = a.truck_id
  left join public.drivers od on od.id = a.driver_id
  left join public.drivers nd on nd.id = x.driver_id
  where x.kind = 'kept' and a.driver_id is distinct from x.driver_id;

  insert into pg_temp._chg (job_id, ji, ti, line_id, kind, detail, rkey)
  select a.job_id, x.ji, x.ti, a.id, 'trailer_changed',
         k.plate || ': trailer ' || coalesce(ot.plate, 'none') || ' → ' || coalesce(nt.plate, 'none'),
         a.id::text
  from pg_temp._rows x
  join public.allocation_trucks a on a.id = x.id
  join public.trucks k on k.id = a.truck_id
  left join public.trailers ot on ot.id = a.trailer_id
  left join public.trailers nt on nt.id = x.trailer_id
  where x.kind = 'kept' and a.trailer_id is distinct from x.trailer_id;

  -- a truck's own status equal to its job's is just the job's
  update pg_temp._rows x set status_id = null
    from pg_temp._jobs j left join public.allocation_jobs a on a.id = j.id
   where j.ji = x.ji and x.status_id = coalesce(j.status_id, a.status_id, v_allocated);

  -- a truck's status changed (not when it simply follows its job's new status)
  insert into pg_temp._chg (job_id, ji, ti, line_id, kind, detail)
  select a.job_id, x.ji, x.ti, a.id, 'status_changed',
         k.plate || ': ' || coalesce(so.name, '—') || ' → ' || coalesce(sn.name, '—')
  from pg_temp._rows x
  join pg_temp._jobs j on j.ji = x.ji
  join public.allocation_trucks a on a.id = x.id
  join public.allocation_jobs oj on oj.id = a.job_id
  join public.trucks k on k.id = a.truck_id
  left join public.statuses so on so.id = coalesce(a.truck_status_id, oj.status_id)
  left join public.statuses sn on sn.id = coalesce(x.status_id, j.status_id, oj.status_id)
  where x.kind = 'kept'
    and coalesce(a.truck_status_id, oj.status_id) is distinct from coalesce(x.status_id, j.status_id, oj.status_id)
    and (x.status_id is not null or a.truck_status_id is not null)
    and not (x.status_id is null and coalesce(j.status_id, oj.status_id) is distinct from oj.status_id);

  -- a first-time add is not a change; driver / trailer filled in where there was none needs no reason
  update pg_temp._chg c set rkey = null
   where c.kind in ('driver_changed', 'trailer_changed') and c.detail like '%: % none → %';

  if not v_existing then
    delete from pg_temp._chg where true;  -- (Supabase refuses DELETE without WHERE)
  end if;

  update pg_temp._chg c
     set reason = coalesce(c.reason, nullif(v_reasons -> c.rkey ->> 'reason', '')),
         note = nullif(trim(v_reasons -> c.rkey ->> 'note'), '')
   where true;
  update pg_temp._chg c set reason = 'moved' where c.kind = 'truck_moved' and c.reason is null;

  for r in
    select distinct on (c.rkey) c.* from pg_temp._chg c where c.rkey is not null order by c.rkey, c.kind
  loop
    if r.reason is null then
      v_errors := v_errors || jsonb_build_object('job', r.ji, 'row', r.ti, 'field', 'reason', 'code', 'reason_required',
        'key', r.rkey, 'message', 'Say why: ' || r.detail || '.');
    elsif r.reason not in ('breakdown', 'driver_absent', 'client_changed', 'moved', 'wrong_entry', 'other') then
      v_errors := v_errors || jsonb_build_object('job', r.ji, 'row', r.ti, 'field', 'reason', 'code', 'reason_invalid',
        'key', r.rkey, 'message', 'Choose a reason from the list: ' || r.detail || '.');
    elsif r.reason = 'other' and r.note is null then
      v_errors := v_errors || jsonb_build_object('job', r.ji, 'row', r.ti, 'field', 'reason', 'code', 'note_required',
        'key', r.rkey, 'message', 'Type the reason: ' || r.detail || '.');
    end if;
  end loop;
  -- one reason covers all changes on the same truck line
  update pg_temp._chg c set reason = d.reason, note = d.note
    from pg_temp._chg d where d.rkey = c.rkey and c.reason is null and d.reason is not null;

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
    -- why each line was taken off (a job cancelled: the job's reason)
    update public.allocation_trucks a
       set change_reason = coalesce(
             (select c.reason from pg_temp._chg c where c.line_id = a.id and c.reason is not null limit 1),
             (select c.reason from pg_temp._chg c where c.job_id = a.job_id and c.kind = 'job_cancelled'),
             'moved')
     where a.id in (select o.id from pg_temp._out o);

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
      insert into public.allocation_jobs (date, base_id, slot, job_type_id, status_id, client_id, vessel,
                                          cargo_type_id, from_place_id, to_place_id, note)
      values (v_date, v_base, v_slot, r.job_type_id, coalesce(r.status_id, v_allocated), r.client_id, r.vessel,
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
       set driver_id = x.driver_id, trailer_id = x.trailer_id, remarks = x.remarks, truck_status_id = x.status_id
      from pg_temp._rows x
     where x.id = a.id and x.kind = 'kept';

    -- new lines (and the new side of swaps)
    for r in
      select x.ji, x.ti, x.id as old_id, x.truck_id, x.trailer_id, x.driver_id, x.remarks, x.status_id, j.id as job_id
      from pg_temp._rows x join pg_temp._jobs j on j.ji = x.ji
      where x.kind in ('new', 'swap')
      order by x.ji, x.ti
    loop
      insert into public.allocation_trucks (job_id, truck_id, trailer_id, driver_id, remarks, truck_status_id)
      values (r.job_id, r.truck_id, r.trailer_id, r.driver_id, r.remarks, r.status_id)
      returning id into v_new_id;
      update pg_temp._rows set new_id = v_new_id where ji = r.ji and ti = r.ti;
      -- link the replaced line: the swapped-out line, or the same truck moved from elsewhere
      update public.allocation_trucks a set replaced_by_row = v_new_id
       where a.id in (select o.id from pg_temp._out o where o.truck_id = r.truck_id)
          or a.id = r.old_id;
    end loop;

    -- trucks added to a job of an allocation that was already saved
    if v_existing then
      insert into pg_temp._chg (job_id, line_id, kind, detail)
      select j.id, x.new_id, 'truck_added', k.plate || ' added'
      from pg_temp._rows x
      join pg_temp._jobs j on j.ji = x.ji and not j.is_new
      join public.trucks k on k.id = x.truck_id
      where x.kind = 'new' and x.truck_id not in (select o.truck_id from pg_temp._out o);
      insert into pg_temp._chg (job_id, kind, detail)
      select j.id, 'job_added', 'Job added' from pg_temp._jobs j where j.is_new and not j.removed;
      -- the new line of a replacement
      update pg_temp._chg c set line_id = x.new_id
        from pg_temp._rows x where c.kind = 'truck_replaced' and x.id = c.line_id and x.kind = 'swap';
    end if;

    insert into public.allocation_changes (date, base_id, job_id, allocation_truck_id, kind, detail, reason, note)
    select v_date, a.base_id, c.job_id, c.line_id, c.kind, c.detail, c.reason, c.note
    from pg_temp._chg c join public.allocation_jobs a on a.id = c.job_id;

    insert into public.allocation_saves (date, base_id, slot, saved_at, saved_by)
    values (v_date, v_base, v_slot, now(), v_uid)
    on conflict (date, base_id, slot) do update set saved_at = excluded.saved_at, saved_by = excluded.saved_by;

    -- trip lines of the shifts this allocation now stands for: link them to its lines
    -- (or "not on allocation" if the truck isn't on it)
    update public.trip_lines t
       set allocation_truck_id = (select a.id from public.allocation_trucks a
                                   where a.truck_id = t.truck_id and a.date = t.date and a.base_id = t.base_id
                                     and a.slot = v_slot and a.status = 'active' limit 1)
     where t.date = v_date and t.base_id = v_base
       and app.effective_slot(t.date, t.base_id, t.shift) = v_slot
       and (t.allocation_truck_id is null
            or exists (select 1 from public.allocation_trucks o where o.id = t.allocation_truck_id and o.slot <> v_slot));
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'code', 'conflict',
      'message', 'Someone else changed the allocation at the same time. Reload the page and try again.')));
  end;

  select array_agg(j.id order by j.ji) into v_job_ids from pg_temp._jobs j;
  return jsonb_build_object('ok', true, 'job_ids', to_jsonb(v_job_ids), 'replaced', v_replaced);
end
$$;

-- A job's status change sets it for all its trucks.
create or replace function public.set_job_status(p_job uuid, p_status uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  j  public.allocation_jobs;
  so text;
  sn public.statuses;
begin
  select * into j from public.allocation_jobs where id = p_job;
  if j.id is null or not app.can_write_allocations(j.base_id, j.date) then
    return jsonb_build_object('ok', false, 'error', 'You can''t change this job.');
  end if;
  select * into sn from public.statuses where id = p_status and active;
  if sn.id is null or sn.system_only then
    return jsonb_build_object('ok', false, 'error', 'Choose a status from the list.');
  end if;
  if sn.name = 'Cancelled' then
    return jsonb_build_object('ok', false, 'error', 'To cancel a job, use Cancel job (it asks for the reason).');
  end if;
  select s.name into so from public.statuses s where s.id = j.status_id;
  if so = 'Cancelled' then
    return jsonb_build_object('ok', false, 'error', 'This job was cancelled.');
  end if;
  if j.status_id is not distinct from p_status then
    return jsonb_build_object('ok', true);
  end if;
  update public.allocation_jobs set status_id = p_status where id = p_job;
  -- the job's status is every truck's again (set a truck's own status after, if it differs)
  update public.allocation_trucks a set truck_status_id = null
   where a.job_id = p_job and a.truck_status_id is not null;
  insert into public.allocation_changes (date, base_id, job_id, kind, detail)
  values (j.date, j.base_id, j.id, 'status_changed', 'Status: ' || coalesce(so, '—') || ' → ' || sn.name);
  return jsonb_build_object('ok', true);
end
$$;

-- One tap: a truck's own status (null = back to its job's status).
create or replace function public.set_truck_status(p_line uuid, p_status uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  a  public.allocation_trucks;
  j  public.allocation_jobs;
  sn public.statuses;
  v_old text;
  v_plate text;
begin
  select * into a from public.allocation_trucks t where t.id = p_line;
  select * into j from public.allocation_jobs x where x.id = a.job_id;
  if a.id is null or not app.can_write_allocations(a.base_id, a.date) then
    return jsonb_build_object('ok', false, 'error', 'You can''t change this truck.');
  end if;
  if a.status <> 'active' then
    return jsonb_build_object('ok', false, 'error', 'This truck is no longer on the job. Reload the page.');
  end if;
  if exists (select 1 from public.statuses s where s.id = j.status_id and s.name = 'Cancelled') then
    return jsonb_build_object('ok', false, 'error', 'This job was cancelled.');
  end if;
  if p_status is not null then
    select * into sn from public.statuses s where s.id = p_status and s.active;
    if sn.id is null or sn.system_only or sn.name = 'Cancelled' then
      return jsonb_build_object('ok', false, 'error', 'Choose a status from the list.');
    end if;
  end if;
  if p_status = j.status_id then
    p_status := null;   -- the same as the job's
  end if;
  if a.truck_status_id is not distinct from p_status then
    return jsonb_build_object('ok', true);
  end if;
  select s.name into v_old from public.statuses s where s.id = coalesce(a.truck_status_id, j.status_id);
  select s.name into sn.name from public.statuses s where s.id = coalesce(p_status, j.status_id);
  select k.plate into v_plate from public.trucks k where k.id = a.truck_id;
  update public.allocation_trucks t set truck_status_id = p_status where t.id = p_line;
  insert into public.allocation_changes (date, base_id, job_id, allocation_truck_id, kind, detail)
  values (a.date, a.base_id, a.job_id, a.id, 'status_changed',
          v_plate || ': ' || coalesce(v_old, '—') || ' → ' || coalesce(sn.name, '—'));
  return jsonb_build_object('ok', true);
end
$$;
revoke all on function public.set_truck_status(uuid, uuid) from public, anon;
grant execute on function public.set_truck_status(uuid, uuid) to authenticated;


-- Dashboard: the truck's own status.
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
    select distinct on (a.truck_id) a.truck_id, a.base_id, a.job_id, a.driver_id, a.trailer_id, a.truck_status_id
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
    left join public.statuses st on st.id = coalesce(al.truck_status_id, j.status_id)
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

-- History: the truck's status.
create or replace view public.history_allocations with (security_invoker = true) as
select a.id, a.date, a.base_id, b.name as base,
       a.truck_id, k.plate as truck, d.id as driver_id, d.full_name as driver, r.plate as trailer,
       jt.name as job_type, c.id as client_id, c.name as client, j.vessel, ct.name as cargo,
       fp.name as from_place, tp.name as to_place, s.name as job_status,
       a.status as plan, a.replaced_at, a.remarks, j.note,
       p.full_name as entered_by, a.created_at, a.change_reason, a.slot,
       coalesce(ts.name, s.name) as truck_status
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
left join public.statuses ts on ts.id = a.truck_status_id
left join public.profiles p on p.id = a.created_by;
