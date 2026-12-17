-- Phase 5b: a saved allocation is changed with a reason, and every change is logged.
--
--   allocation_changes  one row per change to a saved allocation: truck replaced / taken off /
--                       moved / added, driver or trailer changed, status changed, job added or
--                       cancelled, with the reason and who did it. Shown under each job and used
--                       for the "changed after sharing" WhatsApp update.
--   allocation_trucks.change_reason  why a line was replaced (dashboard: "wrong entry" is not a
--                       change of plan).
--   allocation_saves    who saved a day's allocation last, and when.
-- Reasons: breakdown, driver_absent, client_changed, moved, wrong_entry, other (+ note).

create table public.allocation_changes (
  id                  uuid primary key default gen_random_uuid(),
  date                date not null,
  base_id             text not null references public.bases (id),
  job_id              uuid not null references public.allocation_jobs (id) on delete cascade,
  allocation_truck_id uuid references public.allocation_trucks (id) on delete set null,
  kind                text not null check (kind in ('job_added', 'job_cancelled', 'status_changed', 'truck_added',
                        'truck_removed', 'truck_replaced', 'truck_moved', 'driver_changed', 'trailer_changed')),
  detail              text not null,
  reason              text check (reason in ('breakdown', 'driver_absent', 'client_changed', 'moved', 'wrong_entry', 'other')),
  note                text,
  created_by          uuid default auth.uid(),
  by_name             text,      -- who, as a name staff can see (they can't read other profiles)
  created_at          timestamptz not null default now()
);
create index allocation_changes_day_idx on public.allocation_changes (date, base_id, created_at);
create index allocation_changes_job_idx on public.allocation_changes (job_id);

alter table public.allocation_changes enable row level security;
create policy allocation_changes_read on public.allocation_changes for select to authenticated
  using ((select app.can_read_date(date)));
-- written only by the save functions (security definer); nobody edits the log
grant select on public.allocation_changes to authenticated;
create trigger stamp_created_by before insert on public.allocation_changes
  for each row execute function app.stamp_created_by();

alter table public.allocation_trucks add column change_reason text
  check (change_reason in ('breakdown', 'driver_absent', 'client_changed', 'moved', 'wrong_entry', 'other'));

create table public.allocation_saves (
  date        date not null,
  base_id     text not null references public.bases (id),
  saved_at    timestamptz not null default now(),
  saved_by    uuid,
  saved_by_name text,
  primary key (date, base_id)
);

-- The name of whoever is logged in, stamped on the log and the "saved by" line.
create or replace function app.stamp_by_name() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_table_name = 'allocation_saves' then
    new.saved_by_name := (select p.full_name from public.profiles p where p.id = new.saved_by);
  else
    new.by_name := (select p.full_name from public.profiles p where p.id = coalesce(new.created_by, auth.uid()));
  end if;
  return new;
end
$$;
create trigger stamp_by_name before insert on public.allocation_changes
  for each row execute function app.stamp_by_name();
create trigger stamp_by_name before insert or update on public.allocation_saves
  for each row execute function app.stamp_by_name();
alter table public.allocation_saves enable row level security;
create policy allocation_saves_read on public.allocation_saves for select to authenticated
  using ((select app.can_read_date(date)));
grant select on public.allocation_saves to authenticated;

-- Payload as before, plus
--   "reasons": { "<allocation_trucks id>": {"reason": "breakdown", "note": ""}, "job:<job id>": {...} }
-- A line taken off, replaced, or given another driver / trailer, and a job cancelled, need a reason
-- once the day's allocation has been saved. Error code reason_required (with "key").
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
  -- an allocation that was saved before: changes to it need a reason
  select exists (select 1 from public.allocation_jobs a
                  where a.date = v_date and a.base_id = v_base and a.status_id is distinct from v_cancelled)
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

    insert into public.allocation_saves (date, base_id, saved_at, saved_by)
    values (v_date, v_base, now(), v_uid)
    on conflict (date, base_id) do update set saved_at = excluded.saved_at, saved_by = excluded.saved_by;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'code', 'conflict',
      'message', 'Someone else changed the allocation at the same time. Reload the page and try again.')));
  end;

  select array_agg(j.id order by j.ji) into v_job_ids from pg_temp._jobs j;
  return jsonb_build_object('ok', true, 'job_ids', to_jsonb(v_job_ids), 'replaced', v_replaced);
end
$$;

-- ---------------------------------------------------------------------------
-- Move a job along (Allocated -> Loading -> On way ...) with one tap. Cancelling
-- goes through save_allocations, which asks for a reason.
-- ---------------------------------------------------------------------------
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
  insert into public.allocation_changes (date, base_id, job_id, kind, detail)
  values (j.date, j.base_id, j.id, 'status_changed', 'Status: ' || coalesce(so, '—') || ' → ' || sn.name);
  return jsonb_build_object('ok', true);
end
$$;

-- ---------------------------------------------------------------------------
-- A truck reported trips but wasn't on the allocation: add it to a job of that
-- day (dispatcher / admin), with its usual driver and trailer if they are free,
-- and link its trip lines to the new allocation line.
-- ---------------------------------------------------------------------------
create or replace function public.add_truck_to_job(p_job uuid, p_truck uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  j       public.allocation_jobs;
  k       public.trucks;
  v_busy  uuid;
  v_id    uuid;
  v_drv   uuid;
  v_trl   uuid;
  n       int;
begin
  select * into j from public.allocation_jobs where id = p_job;
  if j.id is null or not app.can_write_allocations(j.base_id, j.date) then
    return jsonb_build_object('ok', false, 'error', 'Only the dispatcher for this base can change the allocation.');
  end if;
  if exists (select 1 from public.statuses s where s.id = j.status_id and s.name = 'Cancelled') then
    return jsonb_build_object('ok', false, 'error', 'That job was cancelled. Choose another job.');
  end if;
  select * into k from public.trucks where id = p_truck;
  if k.id is null then
    return jsonb_build_object('ok', false, 'error', 'Truck not found.');
  end if;
  select a.id into v_busy from public.allocation_trucks a
   where a.truck_id = p_truck and a.date = j.date and a.status = 'active';
  if v_busy is not null then
    return jsonb_build_object('ok', false, 'error', k.plate || ' is already on ' || app.alloc_label(v_busy) || '.');
  end if;
  -- usual driver / trailer, if nobody else has them that day
  select k.usual_driver_id into v_drv
   where k.usual_driver_id is not null and not exists (select 1 from public.allocation_trucks a
     where a.driver_id = k.usual_driver_id and a.date = j.date and a.status = 'active');
  select k.usual_trailer_id into v_trl
   where k.usual_trailer_id is not null and not exists (select 1 from public.allocation_trucks a
     where a.trailer_id = k.usual_trailer_id and a.date = j.date and a.status = 'active');

  insert into public.allocation_trucks (job_id, truck_id, driver_id, trailer_id)
  values (p_job, p_truck, v_drv, v_trl) returning id into v_id;
  update public.trip_lines t set allocation_truck_id = v_id
   where t.truck_id = p_truck and t.date = j.date and t.base_id = j.base_id and t.allocation_truck_id is null;
  get diagnostics n = row_count;
  insert into public.allocation_changes (date, base_id, job_id, allocation_truck_id, kind, detail)
  values (j.date, j.base_id, j.id, v_id, 'truck_added', k.plate || ' added (had trips but wasn''t on the allocation)');
  return jsonb_build_object('ok', true, 'id', v_id, 'linked', n);
exception when unique_violation then
  return jsonb_build_object('ok', false, 'error', 'Someone changed the allocation at the same time. Reload and try again.');
end
$$;

revoke all on function public.set_job_status(uuid, uuid) from public, anon;
revoke all on function public.add_truck_to_job(uuid, uuid) from public, anon;
grant execute on function public.set_job_status(uuid, uuid) to authenticated;
grant execute on function public.add_truck_to_job(uuid, uuid) to authenticated;

-- "Wrong entry" corrections are not changes of plan on the dashboard.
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
    select a.date, a.truck_id, a.status, a.change_reason from public.allocation_trucks a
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
           (select count(*) from alloc a where a.date = d.d and a.status = 'replaced'
             and a.change_reason is distinct from 'wrong_entry')::int replaced,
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


-- History: why a line was replaced.
create or replace view public.history_allocations with (security_invoker = true) as
select a.id, a.date, a.base_id, b.name as base,
       a.truck_id, k.plate as truck, d.id as driver_id, d.full_name as driver, r.plate as trailer,
       jt.name as job_type, c.id as client_id, c.name as client, j.vessel, ct.name as cargo,
       fp.name as from_place, tp.name as to_place, s.name as job_status,
       a.status as plan, a.replaced_at, a.remarks, j.note,
       p.full_name as entered_by, a.created_at, a.change_reason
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

