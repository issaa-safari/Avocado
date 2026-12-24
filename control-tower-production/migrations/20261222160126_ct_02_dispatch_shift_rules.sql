-- 20261206192720 allocation_changes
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

-- 20261206192821 shift_close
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

-- 20261210115550 shift_shunting
-- Shift reports are only for shunting, and only at bases that work in shifts (Mombasa).
--
--   bases.has_shifts       Mombasa: yes. Nairobi / Naivasha send loading and transport updates, not shift reports.
--   job type "Packages Shunting" (National Cement packages, Autoports CFS -> Kyoga) counts as shunting.
--   Close shift only waits for trucks on shunting jobs; transport, yard and standby trucks are not on the shift report.

alter table public.bases add column has_shifts boolean not null default false;
update public.bases set has_shifts = true where id = 'mombasa';

insert into public.job_types (name, is_shunting, sort_order)
select 'Packages Shunting', true, 5
where not exists (select 1 from public.job_types where lower(name) = 'packages shunting');

create or replace function app.base_has_shifts(p_base text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((select b.has_shifts from public.bases b where b.id = p_base), false)
$$;
revoke all on function app.base_has_shifts(text) from public;
grant execute on function app.base_has_shifts(text) to authenticated;

-- No shift report at a base without shifts (save_trip_lines and close_shift create one).
create or replace function app.shift_base_check() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if not app.base_has_shifts(new.base_id) then
    raise exception 'Shift reports are only for Mombasa shunting.' using errcode = '22023';
  end if;
  return new;
end
$$;
create trigger shift_base_check before insert or update of base_id on public.shift_reports
  for each row execute function app.shift_base_check();

-- Trucks on shunting jobs of that day and base with no line in this shift yet.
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
  if not app.base_has_shifts(p_base) then
    return jsonb_build_object('ok', false, 'error', 'Shift reports are only for Mombasa shunting.');
  end if;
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
-- 20261210121556 shift_allocations
-- Allocations per shift (Mombasa). Operations may allocate once for the whole day, or again for
-- each shift: allocation -> shift report -> allocation -> shift report.
--
--   allocation_jobs.slot   'day' (whole day, as before) or '1st' / '2nd' / '3rd' (bases with shifts only).
--                          Copied onto allocation_trucks.slot like date and base.
--   A truck, driver or trailer is on one list per base, date and slot. It can be on the 1st and the
--   2nd shift's lists of the same base, but never on two bases the same day.
--   app.effective_slot     the allocation a shift report works to: the shift's own allocation, else
--                          the whole day's, else the latest earlier shift's.
--   allocation_saves       one "last saved" per date, base and slot.

alter table public.allocation_jobs add column slot text not null default 'day'
  check (slot in ('day', '1st', '2nd', '3rd'));
alter table public.allocation_trucks add column slot text not null default 'day';
create index allocation_jobs_date_base_slot_idx on public.allocation_jobs (date, base_id, slot);

-- slot copied from the job, like date and base
create or replace function app.allocation_truck_copy_job() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  select j.date, j.base_id, j.slot into new.date, new.base_id, new.slot
  from public.allocation_jobs j where j.id = new.job_id;
  return new;
end
$$;
drop trigger allocation_trucks_copy_job on public.allocation_trucks;
create trigger allocation_trucks_copy_job
  before insert or update of job_id, date, base_id, slot on public.allocation_trucks
  for each row execute function app.allocation_truck_copy_job();

create or replace function app.allocation_job_cascade() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.allocation_trucks t
     set date = new.date, base_id = new.base_id, slot = new.slot
   where t.job_id = new.id;
  return new;
end
$$;
drop trigger allocation_jobs_cascade on public.allocation_jobs;
create trigger allocation_jobs_cascade
  after update of date, base_id, slot on public.allocation_jobs
  for each row when (old.date is distinct from new.date or old.base_id is distinct from new.base_id
                     or old.slot is distinct from new.slot)
  execute function app.allocation_job_cascade();

-- Shift allocations only at bases that work in shifts (Mombasa).
create or replace function app.allocation_slot_check() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.slot <> 'day' and not app.base_has_shifts(new.base_id) then
    raise exception 'Shift allocations are only for Mombasa. Use Whole day.' using errcode = '22023';
  end if;
  return new;
end
$$;
create trigger allocation_slot_check before insert or update of slot, base_id on public.allocation_jobs
  for each row execute function app.allocation_slot_check();

-- Rules 1-3 per slot: one active line per truck / driver / trailer per date and slot ...
drop index public.allocation_trucks_one_active_truck_per_day;
drop index public.allocation_trucks_one_active_driver_per_day;
drop index public.allocation_trucks_one_active_trailer_per_day;
create unique index allocation_trucks_one_active_truck_per_slot
  on public.allocation_trucks (truck_id, date, slot) where status = 'active';
create unique index allocation_trucks_one_active_driver_per_slot
  on public.allocation_trucks (driver_id, date, slot) where status = 'active' and driver_id is not null;
create unique index allocation_trucks_one_active_trailer_per_slot
  on public.allocation_trucks (trailer_id, date, slot) where status = 'active' and trailer_id is not null;

-- ... and never on two bases the same day (the save functions check first and offer the move;
-- this is the backstop, raised as a unique violation like the indexes).
create or replace function app.allocation_one_base_per_day() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status <> 'active' then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtext('alloc-truck:' || new.truck_id || ':' || new.date));
  if exists (select 1 from public.allocation_trucks a
              where a.id <> new.id and a.date = new.date and a.status = 'active' and a.base_id <> new.base_id
                and (a.truck_id = new.truck_id
                     or (new.driver_id is not null and a.driver_id = new.driver_id)
                     or (new.trailer_id is not null and a.trailer_id = new.trailer_id))) then
    raise exception 'Already allocated at another base that day.' using errcode = '23505';
  end if;
  return new;
end
$$;
create trigger allocation_trucks_one_base_per_day  -- after allocation_trucks_copy_job (alphabetical)
  before insert or update of truck_id, driver_id, trailer_id, status, date, base_id on public.allocation_trucks
  for each row execute function app.allocation_one_base_per_day();

alter table public.allocation_saves add column slot text not null default 'day';
alter table public.allocation_saves drop constraint allocation_saves_pkey;
alter table public.allocation_saves add primary key (date, base_id, slot);

create or replace function app.slot_rank(p_slot text) returns int
language sql immutable set search_path = ''
as $$
  select case p_slot when 'day' then 0 when '1st' then 1 when '2nd' then 2 when '3rd' then 3 end
$$;

-- The allocation a shift report works to.
create or replace function app.effective_slot(p_date date, p_base text, p_shift text) returns text
language sql stable security definer set search_path = ''
as $$
  with live as (
    select distinct j.slot
    from public.allocation_jobs j
    left join public.statuses s on s.id = j.status_id
    where j.date = p_date and j.base_id = p_base and coalesce(s.name, '') <> 'Cancelled'
  )
  select coalesce(
    (select l.slot from live l where l.slot = p_shift),
    (select l.slot from live l where l.slot = 'day'),
    (select l.slot from live l
      where app.slot_rank(l.slot) < app.slot_rank(p_shift) and l.slot <> 'day'
      order by app.slot_rank(l.slot) desc limit 1),
    'day')
$$;
revoke all on function app.effective_slot(date, text, text) from public;
grant execute on function app.effective_slot(date, text, text) to authenticated;

-- "HANANN → NAIVASHA ICD (Mombasa, 2nd shift)"
create or replace function app.alloc_label(p_row uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select concat(coalesce(c.name, jt.name, 'another job'),
                case when tp.name is not null then ' → ' || tp.name end,
                ' (' || b.name || case when t.slot <> 'day' then ', ' || t.slot || ' shift' else '' end || ')')
  from public.allocation_trucks t
  join public.allocation_jobs j on j.id = t.job_id
  join public.bases b on b.id = t.base_id
  left join public.clients c on c.id = j.client_id
  left join public.job_types jt on jt.id = j.job_type_id
  left join public.places tp on tp.id = j.to_place_id
  where t.id = p_row
$$;

-- ---------------------------------------------------------------------------
-- save_allocations: as before, plus "slot" in the payload (default 'day').
-- ---------------------------------------------------------------------------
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
   where a.truck_id = p_truck and a.date = j.date and a.status = 'active'
     and (a.base_id <> j.base_id or a.slot = j.slot);
  if v_busy is not null then
    return jsonb_build_object('ok', false, 'error', k.plate || ' is already on ' || app.alloc_label(v_busy) || '.');
  end if;
  -- usual driver / trailer, if nobody else has them that day
  select k.usual_driver_id into v_drv
   where k.usual_driver_id is not null and not exists (select 1 from public.allocation_trucks a
     where a.driver_id = k.usual_driver_id and a.date = j.date and a.status = 'active'
       and (a.base_id <> j.base_id or a.slot = j.slot));
  select k.usual_trailer_id into v_trl
   where k.usual_trailer_id is not null and not exists (select 1 from public.allocation_trucks a
     where a.trailer_id = k.usual_trailer_id and a.date = j.date and a.status = 'active'
       and (a.base_id <> j.base_id or a.slot = j.slot));

  insert into public.allocation_trucks (job_id, truck_id, driver_id, trailer_id)
  values (p_job, p_truck, v_drv, v_trl) returning id into v_id;
  update public.trip_lines t set allocation_truck_id = v_id
   where t.truck_id = p_truck and t.date = j.date and t.base_id = j.base_id and t.allocation_truck_id is null
     and app.effective_slot(t.date, t.base_id, t.shift) = j.slot;
  get diagnostics n = row_count;
  insert into public.allocation_changes (date, base_id, job_id, allocation_truck_id, kind, detail)
  values (j.date, j.base_id, j.id, v_id, 'truck_added', k.plate || ' added (had trips but wasn''t on the allocation)');
  return jsonb_build_object('ok', true, 'id', v_id, 'linked', n);
exception when unique_violation then
  return jsonb_build_object('ok', false, 'error', 'Someone changed the allocation at the same time. Reload and try again.');
end
$$;

-- save_trip_lines: links a line to the allocation its shift works to.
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
$$;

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

-- History: which allocation (whole day or shift) a line was on.
create or replace view public.history_allocations with (security_invoker = true) as
select a.id, a.date, a.base_id, b.name as base,
       a.truck_id, k.plate as truck, d.id as driver_id, d.full_name as driver, r.plate as trailer,
       jt.name as job_type, c.id as client_id, c.name as client, j.vessel, ct.name as cargo,
       fp.name as from_place, tp.name as to_place, s.name as job_status,
       a.status as plan, a.replaced_at, a.remarks, j.note,
       p.full_name as entered_by, a.created_at, a.change_reason, a.slot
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

-- 20261210125557 permissions
-- Per-user permissions instead of fixed roles. An admin ticks what each person may do, and which bases.
--
--   profiles.permissions  allocation.view, allocation.edit, shift.enter, shift.close, shift.reopen, reports,
--                         dashboard, history, master_data, users, any_date
--   profiles.bases        the bases they work on (or all_bases)
--   profiles.role         now only the preset the user was set up from (Admin, Manager, Dispatcher,
--                         Shift clerk); null = custom. A profile inserted with a role and no permissions
--                         gets that preset's permissions and bases.
--   any_date              without it, people work on yesterday .. tomorrow and read from yesterday on.
--   dashboard / history   read any date.
--   bases                 what they may change and report on. Everyone still sees today's work of every
--                         base (the fleet is shared: "Change of plan? ... Move it?").
-- The helper functions the security rules use (is_admin, can_write_allocations, ...) now check
-- permissions, so every existing rule keeps holding.

alter table public.profiles drop constraint staff_have_base;
alter table public.profiles alter column role drop not null;
alter table public.profiles
  add column permissions text[],
  add column bases       text[] not null default '{}',
  add column all_bases   boolean not null default false;

create or replace function app.all_permissions() returns text[]
language sql immutable set search_path = ''
as $$
  select array['allocation.view', 'allocation.edit', 'shift.enter', 'shift.close', 'shift.reopen', 'reports',
               'dashboard', 'history', 'master_data', 'users', 'any_date']
$$;

create or replace function app.role_preset(p_role public.app_role) returns text[]
language sql immutable set search_path = ''
as $$
  select case p_role
    when 'admin' then app.all_permissions()
    when 'manager' then array['allocation.view', 'reports', 'dashboard', 'history']
    when 'dispatcher' then array['allocation.view', 'allocation.edit', 'shift.enter', 'shift.close', 'shift.reopen', 'reports']
    when 'clerk' then array['shift.enter', 'shift.close', 'reports']
    else '{}'::text[] end
$$;

update public.profiles p
   set permissions = app.role_preset(p.role),
       all_bases = p.role in ('admin', 'manager'),
       bases = case when p.base_id is not null then array[p.base_id] else '{}' end
 where true;
alter table public.profiles alter column permissions set not null;
alter table public.profiles alter column permissions set default '{}';
alter table public.profiles add constraint permissions_known check (permissions <@ app.all_permissions());

-- Presets for profiles created with a role only (scripts, tests); bases checked; base_id = home base.
create or replace function app.profile_permissions() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' and (new.permissions is null or new.permissions = '{}') and new.role is not null then
    new.permissions := app.role_preset(new.role);
    if new.role in ('admin', 'manager') then
      new.all_bases := true;
    elsif new.bases = '{}' and new.base_id is not null then
      new.bases := array[new.base_id];
    end if;
  end if;
  new.permissions := coalesce(new.permissions, '{}');
  select coalesce(array_agg(distinct x order by x), '{}') into new.permissions from unnest(new.permissions) x;
  if exists (select 1 from unnest(new.bases) b where not exists (select 1 from public.bases w where w.id = b)) then
    raise exception 'Unknown base.' using errcode = '23503';
  end if;
  if not new.all_bases and (new.base_id is null or not new.base_id = any (new.bases)) then
    new.base_id := new.bases[1];
  end if;
  return new;
end
$$;
create trigger profile_permissions before insert or update of permissions, bases, all_bases, base_id, role
  on public.profiles for each row execute function app.profile_permissions();

-- ---------------------------------------------------------------------------
-- What the logged-in user may do
-- ---------------------------------------------------------------------------
create or replace function app.has_perm(p_perm text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((select p_perm = any (p.permissions) from public.profiles p where p.id = auth.uid() and p.active), false)
$$;

create or replace function app.base_ok(p_base text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((select p.all_bases or p_base = any (p.bases) from public.profiles p where p.id = auth.uid() and p.active), false)
$$;

create or replace function app.is_active_user() returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.profiles p where p.id = auth.uid() and p.active) $$;

-- Users permission: manage users and bases (and everything the old admin role could).
create or replace function app.is_admin() returns boolean
language sql stable security definer set search_path = ''
as $$ select app.has_perm('users') $$;

-- read all history: users, dashboard or history permission
create or replace function app.can_read_all() returns boolean
language sql stable security definer set search_path = ''
as $$ select app.has_perm('users') or app.has_perm('dashboard') or app.has_perm('history') $$;

-- enters work (may add trucks, drivers ... while doing it)
create or replace function app.is_staff() returns boolean
language sql stable security definer set search_path = ''
as $$ select app.has_perm('allocation.edit') or app.has_perm('shift.enter') $$;

create or replace function app.write_date_ok(p_date date) returns boolean
language sql stable security definer set search_path = ''
as $$ select app.has_perm('any_date') or app.staff_can_write_date(p_date) $$;

create or replace function app.can_write_allocations(p_base text, p_date date) returns boolean
language sql stable security definer set search_path = ''
as $$ select app.has_perm('allocation.edit') and app.base_ok(p_base) and app.write_date_ok(p_date) $$;

create or replace function app.can_write_shift(p_base text, p_date date) returns boolean
language sql stable security definer set search_path = ''
as $$ select app.has_perm('shift.enter') and app.base_ok(p_base) and app.write_date_ok(p_date) $$;

create or replace function app.can_close_shift(p_base text, p_date date) returns boolean
language sql stable security definer set search_path = ''
as $$ select app.has_perm('shift.close') and app.base_ok(p_base) and app.write_date_ok(p_date) $$;

create or replace function app.can_reopen_shift(p_base text, p_date date) returns boolean
language sql stable security definer set search_path = ''
as $$ select app.has_perm('shift.reopen') and app.base_ok(p_base) and app.write_date_ok(p_date) $$;

-- Dates anyone may read: from yesterday on; any date with Any date, Dashboard, History or Users.
create or replace function app.can_read_date(p_date date) returns boolean
language sql stable security definer set search_path = ''
as $$
  select app.is_active_user()
     and (app.has_perm('any_date') or app.can_read_all() or app.staff_can_read_date(p_date))
$$;

create or replace function app.require_read_all() returns void
language plpgsql stable set search_path = ''
as $$
begin
  if not (app.has_perm('dashboard') or app.has_perm('users')) then
    raise exception 'You don''t have the Dashboard permission.' using errcode = '42501';
  end if;
end
$$;

-- Master data: the Master data permission edits; others' additions are marked for checking.
create or replace function app.master_before_insert() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is not null then
    new.created_by := auth.uid();          -- clients cannot claim another author
    if not app.has_perm('master_data') then
      new.added_by_staff := true;
    end if;
  end if;
  return new;
end
$$;

grant execute on all functions in schema app to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Policies: master data follows Master data; reports follow Reports and the user's bases.
-- (Reads keep using can_read_date.)
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['clients', 'places', 'job_types', 'cargo_types', 'statuses', 'trailers', 'drivers', 'trucks']
  loop
    execute format('drop policy %I on public.%I', t || '_admin', t);
    execute format('create policy %I on public.%I for all to authenticated
                    using ((select app.has_perm(''master_data''))) with check ((select app.has_perm(''master_data'')))',
                   t || '_admin', t);
  end loop;
end
$$;

drop policy reports_insert on public.reports;
create policy reports_insert on public.reports for insert to authenticated
  with check (app.has_perm('reports') and app.base_ok(base_id) and app.can_read_date(date)
              and (date <= app.today() + 1 or app.has_perm('any_date')));

-- Close shift needs the Close permission; reopen the Reopen permission.
create or replace function public.close_shift(p_date date, p_base text, p_shift text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_missing text[];
  v_id      uuid;
begin
  if not app.base_has_shifts(p_base) then
    return jsonb_build_object('ok', false, 'error', 'Shift reports are only for Mombasa shunting.');
  end if;
  if not app.can_close_shift(p_base, p_date) then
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
  -- the Reopen permission for this base (yesterday .. tomorrow, or any date)
  if not app.can_reopen_shift(p_base, p_date) then
    return jsonb_build_object('ok', false, 'error', 'You don''t have permission to reopen shift reports for this base.');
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

-- Merging duplicates needs the Master data permission.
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
  if not app.has_perm('master_data') then
    return jsonb_build_object('ok', false, 'error', 'You don''t have the Master data permission.');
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
-- 20261210131226 trips_on_road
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
-- 20261210132717 whole_day_shift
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
-- 20261210135534 truck_status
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

-- 20261214142659 wialon_units
-- Link trucks to their GPS units in Wialon (plate -> Wialon unit id), from Operations' list of 14/12/2026.
-- Trucks not on the list keep no unit and show "No GPS" in the app. Plates not in the app are skipped.

-- One Wialon unit belongs to one truck.
create unique index trucks_wialon_unit_uniq on public.trucks (wialon_unit_id) where wialon_unit_id is not null;
alter table public.trucks add constraint trucks_wialon_unit_digits check (wialon_unit_id ~ '^[0-9]{1,12}$');

update public.trucks t set wialon_unit_id = m.unit_id
from (values
  ('KBS380A', '30660269'),
  ('KCQ814E', '30692078'),
  ('KCR471G', '30670001'),
  ('KDK105Z', '30660270'),
  ('KDK106Z', '30612065'),
  ('KDK114Z', '30669995'),
  ('KDK115Z', '30692080'),
  ('KDK116Z', '30679931'),
  ('KDK117Z', '30666038'),
  ('KDK125Z', '30660272'),
  ('KDK126Z', '30612062'),
  ('KDK129Z', '30666026'),
  ('KDK130Z', '30660275'),
  ('KDK133Z', '30692076'),
  ('KDK672K', '30666041'),
  ('KDK678K', '30666023'),
  ('KDK687K', '30666035'),
  ('KDK688K', '30670004'),
  ('KDK689K', '30666044'),
  ('KDK692K', '30666029'),
  ('KDQ677N', '30680302'),
  ('KDQ911P', '30680299'),
  ('KDQ912P', '30660277'),
  ('KDQ914P', '30612058'),
  ('KDQ915P', '30680324'),
  ('KDV655V', '30680300'),
  ('KDW371T', '30083014'),
  ('KDW372T', '30082970'),
  ('KDW373T', '30082943'),
  ('KDW374T', '30082920'),
  ('KDW375T', '30082964'),
  ('KDW376T', '30082871'),
  ('KDW377T', '30082880'),
  ('KDW378T', '30082850'),
  ('KDW379T', '30082776'),
  ('KDW380T', '30082817'),
  ('KDW381T', '30082847'),
  ('KDW382T', '30082762'),
  ('KDW383T', '30082780'),
  ('KDX064S', '30218399'),
  ('KDX065S', '30230276'),
  ('KDX066S', '30259061'),
  ('KDX067S', '30279092'),
  ('KDX068S', '30278964'),
  ('KDX069S', '30278869'),
  ('KDX071S', '30259062'),
  ('KDX072S', '30257014'),
  ('KDX488H', '30680327'),
  ('KDX561R', '30218422'),
  ('KDX561S', '30279925'),
  ('KDX562R', '30230274'),
  ('KDX562S', '30278915'),
  ('KDX563R', '30244748'),
  ('KDX563S', '30279934'),
  ('KDX564R', '30218407'),
  ('KDX564S', '30279125'),
  ('KDX565R', '30279130'),
  ('KDX565S', '30257017'),
  ('KDX566R', '30218414'),
  ('KDX566S', '30257023'),
  ('KDX567R', '30218404'),
  ('KDX567S', '30278856'),
  ('KDX568R', '30218412'),
  ('KDX568S', '30257035'),
  ('KDX569R', '30259058'),
  ('KDX569S', '30257018'),
  ('KDX570R', '30244941'),
  ('KDX570S', '30257049'),
  ('KDX571R', '30230275'),
  ('KDX571S', '30278959'),
  ('KDX572R', '30244943'),
  ('KDX572S', '30259057'),
  ('KDX573R', '30218417'),
  ('KDX573S', '30259053'),
  ('KDX575R', '30278917'),
  ('KDX576R', '30293458'),
  ('KDX577R', '30244946'),
  ('KDX578R', '30279082'),
  ('KDX579R', '30279924'),
  ('KDX580R', '30218418'),
  ('KDY193L', '30364226')
) as m(plate, unit_id)
where t.plate = m.plate and t.wialon_unit_id is distinct from m.unit_id;

revoke execute on all functions in schema public from public, anon;
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
