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
