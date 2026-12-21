-- Stage 2B: truck progress (built 21/12/2026).
--
--  1. Steps: Allocated → Loading → On Way → Arrived → Offloaded → On Way Back → Back in Yard (new status).
--     statuses.step names the step of each status; statuses.problem marks Waiting Fuel, In Yard - Repair,
--     Breakdown and Standby, which are now a "problem" flag on the truck that keeps its step.
--     A truck's step is still its status (allocation_trucks.truck_status_id, or its job's status).
--  2. truck_steps: each step with its time, who set it (a person or GPS), the site, and a reason when a
--     person corrects one. Corrections never delete: a step that is undone is kept with voided_at.
--     Only people's rows go in the audit log (GPS rows do not).
--  3. allocation_trucks: step_at, problem_status_id, finished_at / finished_how, moved_to_line.
--     Back in Yard finishes the truck. Existing trucks with a problem status get it copied to the flag.
--  4. GPS (apply_gps_steps, called at the end of each gps-sync run): only moves a truck forward, never
--     before a person's last step. A visit counts only after 10 minutes inside.
--        inside the loading site (From place's sites, else any loading site) → Loading; leaves → On Way
--        inside one of the job's exact sites (else the To place's sites, else the client's only visited
--          site) → Arrived; leaves → Offloaded (if not tapped, marked "GPS: left the client") and On Way Back
--        inside a yard after Offloaded / On Way Back → Back in Yard
--     GPS changes to allocation_trucks / allocation_jobs are not in the audit log (people's changes still are).
--  5. The job's status follows its least-advanced truck; Completed when every truck is finished.
--     set_job_status: a step moves each truck forward to it (never back); a problem goes on every truck.
--  6. Still out: a truck that left (Loading or later) and is not back stays on its job and Job File.
--     Putting it on a later allocation asks: Back in yard, or Move to this job (logged).
--     Only trucks allocated from the day this migration runs (app.progress_settings) are tracked.
--  7. truck_progress(date, base): steps, times, hints ("Stopped at X (not on this job)", "Stopped 45 min
--     at … (no site)", "Waiting outside"), queue time and time inside the client's site.

-- ===========================================================================
-- 1. Statuses: steps and problems
-- ===========================================================================
alter table public.statuses
  add column step    text unique check (step in ('allocated', 'loading', 'on_way', 'arrived', 'offloaded', 'on_way_back', 'back_in_yard')),
  add column problem boolean not null default false;
comment on column public.statuses.step is 'The truck progress step this status stands for (Stage 2B).';
comment on column public.statuses.problem is 'A problem (fuel, repair, breakdown, standby): a flag on the truck that keeps its step.';

update public.statuses s set sort_order = s.sort_order + 1
 where s.sort_order >= 7
   and not exists (select 1 from public.statuses b where app.normalize_name(b.name) = app.normalize_name('Back in Yard'));
insert into public.statuses (name, sort_order)
select 'Back in Yard', 7
 where not exists (select 1 from public.statuses b where app.normalize_name(b.name) = app.normalize_name('Back in Yard'));

update public.statuses s set step = x.step
  from (values ('Allocated', 'allocated'), ('Loading', 'loading'), ('On Way', 'on_way'), ('Arrived', 'arrived'),
               ('Offloaded', 'offloaded'), ('On Way Back', 'on_way_back'), ('Back in Yard', 'back_in_yard')) x(name, step)
 where app.normalize_name(s.name) = app.normalize_name(x.name) and s.merged_into_id is null;
update public.statuses s set problem = true
 where app.normalize_name(s.name) in (app.normalize_name('Waiting Fuel'), app.normalize_name('In Yard - Repair'),
                                      app.normalize_name('Breakdown'), app.normalize_name('Standby'));

create or replace function app.step_rank(p_step text) returns int
language sql immutable set search_path = ''
as $$
  select case p_step when 'allocated' then 1 when 'loading' then 2 when 'on_way' then 3 when 'arrived' then 4
                     when 'offloaded' then 5 when 'on_way_back' then 6 when 'back_in_yard' then 7 end
$$;

create or replace function app.step_label(p_step text) returns text
language sql immutable set search_path = ''
as $$
  select case p_step when 'allocated' then 'Allocated' when 'loading' then 'Loading' when 'on_way' then 'On Way'
                     when 'arrived' then 'Arrived' when 'offloaded' then 'Offloaded' when 'on_way_back' then 'On Way Back'
                     when 'back_in_yard' then 'Back in Yard' end
$$;

-- ===========================================================================
-- 2. Settings: tracking starts today (older trucks are never "still out")
-- ===========================================================================
create table app.progress_settings (
  id          int primary key default 1 check (id = 1),
  started_on  date not null,
  min_minutes int not null default 10 check (min_minutes between 1 and 120)
);
alter table app.progress_settings enable row level security;
insert into app.progress_settings (started_on) values (app.today());

create or replace function app.tracking_start() returns date
language sql stable security definer set search_path = ''
as $$ select coalesce((select s.started_on from app.progress_settings s where s.id = 1), app.today()) $$;

create or replace function app.min_inside() returns interval
language sql stable security definer set search_path = ''
as $$ select make_interval(mins => coalesce((select s.min_minutes from app.progress_settings s where s.id = 1), 10)) $$;

-- ===========================================================================
-- 3. Truck lines: progress columns
-- ===========================================================================
alter table public.allocation_trucks
  add column step_at           timestamptz,
  add column problem_status_id uuid references public.statuses (id),
  add column problem_at        timestamptz,
  add column finished_at       timestamptz,
  add column finished_how      text check (finished_how in ('yard', 'moved', 'job_completed')),
  add column moved_to_line     uuid references public.allocation_trucks (id) on delete set null;
alter table public.allocation_trucks add constraint allocation_trucks_finished_check
  check ((finished_at is null) = (finished_how is null));
comment on column public.allocation_trucks.step_at is 'When the truck reached its current step (Stage 2B).';
comment on column public.allocation_trucks.problem_status_id is 'A problem (Waiting Fuel, Repair, Breakdown, Standby) that keeps the step.';
comment on column public.allocation_trucks.finished_at is 'Back in yard, moved to a later job, or its job completed. Null = still on this job.';
create index allocation_trucks_open_idx on public.allocation_trucks (truck_id, date) where finished_at is null and status = 'active';

-- existing trucks with a problem status: copy it to the flag (their status is kept as it is)
update public.allocation_trucks a set problem_status_id = a.truck_status_id
  from public.statuses s
 where s.id = a.truck_status_id and s.problem and a.problem_status_id is null;

-- GPS changes to truck lines and jobs are not people's changes: keep them out of the audit log
drop trigger audit on public.allocation_trucks;
create trigger audit after insert or update or delete on public.allocation_trucks for each row
  when (current_setting('app.gps_steps', true) is distinct from 'on') execute function app.audit();
drop trigger audit on public.allocation_jobs;
create trigger audit after insert or update or delete on public.allocation_jobs for each row
  when (current_setting('app.gps_steps', true) is distinct from 'on') execute function app.audit();

-- ===========================================================================
-- 4. Step history
-- ===========================================================================
create table public.truck_steps (
  id          uuid primary key default gen_random_uuid(),
  line_id     uuid not null references public.allocation_trucks (id) on delete cascade,
  truck_id    uuid not null references public.trucks (id),
  date        date not null,
  base_id     text not null references public.bases (id),
  kind        text not null default 'step' check (kind in ('step', 'problem', 'problem_cleared', 'moved', 'carried', 'finished')),
  step        text check (step in ('allocated', 'loading', 'on_way', 'arrived', 'offloaded', 'on_way_back', 'back_in_yard')),
  at          timestamptz not null,
  source      text not null check (source in ('staff', 'gps')),
  set_by      uuid default auth.uid(),
  by_name     text,
  geofence_id bigint,
  site_name   text,
  note        text,
  reason      text,
  voided_at   timestamptz,
  voided_by   uuid,
  created_at  timestamptz not null default now(),
  check (kind <> 'step' or step is not null)
);
create index truck_steps_line_idx on public.truck_steps (line_id, at);
create index truck_steps_day_idx on public.truck_steps (date, base_id);
comment on table public.truck_steps is 'Truck progress steps (Stage 2B). Only people''s rows are in the audit log.';

alter table public.truck_steps enable row level security;
create policy truck_steps_read on public.truck_steps for select to authenticated
  using ((select app.can_read_date(date)));
-- written only by the step functions below
grant select on public.truck_steps to authenticated;
grant all on public.truck_steps to service_role;
create trigger audit after insert or update on public.truck_steps for each row
  when (new.source = 'staff') execute function app.audit();
create trigger audit_delete after delete on public.truck_steps for each row
  when (old.source = 'staff') execute function app.audit();

-- ===========================================================================
-- 5. A line's step, setting a step, the job following its trucks
-- ===========================================================================
-- The step of a truck line: its own status, else its job's; a problem status = the job's step, else Allocated.
create or replace function app.line_step(p_line uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select coalesce(s.step, case when s.name = 'Completed' then 'back_in_yard' end, js.step,
                  case when js.name = 'Completed' then 'back_in_yard' end, 'allocated')
    from public.allocation_trucks a
    join public.allocation_jobs j on j.id = a.job_id
    left join public.statuses s on s.id = coalesce(a.truck_status_id, j.status_id)
    left join public.statuses js on js.id = j.status_id
   where a.id = p_line
$$;

-- The job's status follows its least-advanced unfinished truck; Completed when all are finished.
create or replace function app.sync_job_status(p_job uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  j        public.allocation_jobs;
  v_cur    public.statuses;
  v_min    int;
  v_n      int;
  v_open   int;
  v_target uuid;
begin
  select * into j from public.allocation_jobs where id = p_job;
  select * into v_cur from public.statuses where id = j.status_id;
  if j.id is null or v_cur.name in ('Cancelled', 'Completed', 'Replaced') then
    return;
  end if;
  select count(*), count(*) filter (where a.finished_at is null),
         min(app.step_rank(app.line_step(a.id))) filter (where a.finished_at is null)
    into v_n, v_open, v_min
    from public.allocation_trucks a where a.job_id = p_job and a.status = 'active';
  if v_n = 0 then
    return;
  end if;
  if v_open = 0 then
    select s.id into v_target from public.statuses s where s.name = 'Completed' and s.active;
  else
    select s.id into v_target from public.statuses s where app.step_rank(s.step) = v_min;
  end if;
  if v_target is null or v_target = j.status_id then
    return;
  end if;
  -- trucks following the job keep the status they have now
  update public.allocation_trucks a set truck_status_id = j.status_id
   where a.job_id = p_job and a.status = 'active' and a.truck_status_id is null;
  update public.allocation_jobs set status_id = v_target where id = p_job;
end
$$;

-- Record a step and make it the truck's status. A step at or before the current one (a correction)
-- keeps the old rows with voided_at. Back in Yard finishes the truck.
create or replace function app.put_step(p_line uuid, p_step text, p_at timestamptz, p_source text,
                                        p_geofence bigint default null, p_site text default null,
                                        p_note text default null, p_reason text default null) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  a      public.allocation_trucks;
  v_cur  int;
  v_new  int := app.step_rank(p_step);
  v_stat uuid;
begin
  select * into a from public.allocation_trucks where id = p_line for update;
  select s.id into v_stat from public.statuses s where s.step = p_step;
  if a.id is null or v_new is null or v_stat is null then
    raise exception 'Unknown truck line or step.';
  end if;
  v_cur := app.step_rank(app.line_step(p_line));
  if v_new <= v_cur then
    update public.truck_steps t set voided_at = now(), voided_by = auth.uid()
     where t.line_id = p_line and t.kind = 'step' and t.voided_at is null and app.step_rank(t.step) >= v_new;
  end if;
  insert into public.truck_steps (line_id, truck_id, date, base_id, kind, step, at, source, set_by, by_name,
                                  geofence_id, site_name, note, reason)
  values (a.id, a.truck_id, a.date, a.base_id, 'step', p_step, p_at, p_source,
          case when p_source = 'staff' then auth.uid() end,
          case when p_source = 'staff' then (select p.full_name from public.profiles p where p.id = auth.uid()) end,
          p_geofence, p_site, p_note, nullif(trim(coalesce(p_reason, '')), ''));
  update public.allocation_trucks t
     set truck_status_id = v_stat,
         step_at = p_at,
         finished_at = case when p_step = 'back_in_yard' then p_at end,
         finished_how = case when p_step = 'back_in_yard' then 'yard' end,
         moved_to_line = case when p_step = 'back_in_yard' then t.moved_to_line end
   where t.id = p_line;
  perform app.sync_job_status(a.job_id);
end
$$;
revoke all on function app.put_step(uuid, text, timestamptz, text, bigint, text, text, text) from public, anon, authenticated;

-- Who may move a truck's steps: allocation editors for the base, on the line's day or today
-- (a truck still out from an earlier day is moved on from today's screen).
create or replace function app.can_move_line(p_base text, p_date date) returns boolean
language sql stable security definer set search_path = ''
as $$ select app.can_write_allocations(p_base, p_date) or app.can_write_allocations(p_base, app.today()) $$;

-- One tap: the truck's next step (or any step; going back or re-timing a step needs a reason).
create or replace function public.set_truck_step(p_line uuid, p_step text, p_at timestamptz default null,
                                                 p_reason text default null) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  a     public.allocation_trucks;
  j     public.allocation_jobs;
  v_at  timestamptz := coalesce(p_at, now());
  v_cur text;
begin
  select * into a from public.allocation_trucks t where t.id = p_line;
  select * into j from public.allocation_jobs x where x.id = a.job_id;
  if a.id is null or not app.can_move_line(a.base_id, a.date) then
    return jsonb_build_object('ok', false, 'error', 'You can''t change this truck.');
  end if;
  if a.status <> 'active' then
    return jsonb_build_object('ok', false, 'error', 'This truck is no longer on the job. Reload the page.');
  end if;
  if a.finished_how = 'moved' then
    return jsonb_build_object('ok', false, 'error', 'This truck moved to a later job. Change it there.');
  end if;
  if exists (select 1 from public.statuses s where s.id = j.status_id and s.name = 'Cancelled') then
    return jsonb_build_object('ok', false, 'error', 'This job was cancelled.');
  end if;
  if app.step_rank(p_step) is null then
    return jsonb_build_object('ok', false, 'error', 'Choose a step from the list.');
  end if;
  if v_at > now() + interval '5 minutes' then
    return jsonb_build_object('ok', false, 'error', 'That time is in the future.');
  end if;
  if v_at < (a.date::timestamp at time zone 'Africa/Nairobi') - interval '1 day' then
    return jsonb_build_object('ok', false, 'error', 'That time is before the truck''s allocation day.');
  end if;
  v_cur := app.line_step(p_line);
  if app.step_rank(p_step) <= app.step_rank(v_cur) and length(trim(coalesce(p_reason, ''))) < 3 then
    return jsonb_build_object('ok', false, 'error', 'The truck is already at ' || app.step_label(v_cur) || '. Say why you are correcting it.',
                              'needs_reason', true);
  end if;
  if app.step_rank(p_step) > app.step_rank(v_cur) and a.step_at is not null and v_at < a.step_at then
    return jsonb_build_object('ok', false, 'error', app.step_label(p_step) || ' can''t be before ' || app.step_label(v_cur) || ' ('
                              || to_char(a.step_at at time zone 'Africa/Nairobi', 'DD/MM HH24:MI') || ').');
  end if;
  perform app.put_step(p_line, p_step, v_at, 'staff', null, null, null, p_reason);
  return jsonb_build_object('ok', true, 'step', p_step);
end
$$;
revoke all on function public.set_truck_step(uuid, text, timestamptz, text) from public, anon;
grant execute on function public.set_truck_step(uuid, text, timestamptz, text) to authenticated;

-- A problem on the truck (null = cleared). The step stays.
create or replace function public.set_truck_problem(p_line uuid, p_status uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  a      public.allocation_trucks;
  j      public.allocation_jobs;
  sn     public.statuses;
  v_old  text;
  v_step text;
begin
  select * into a from public.allocation_trucks t where t.id = p_line;
  select * into j from public.allocation_jobs x where x.id = a.job_id;
  if a.id is null or not app.can_move_line(a.base_id, a.date) then
    return jsonb_build_object('ok', false, 'error', 'You can''t change this truck.');
  end if;
  if a.status <> 'active' or a.finished_how = 'moved' then
    return jsonb_build_object('ok', false, 'error', 'This truck is no longer on the job. Reload the page.');
  end if;
  if exists (select 1 from public.statuses s where s.id = j.status_id and s.name = 'Cancelled') then
    return jsonb_build_object('ok', false, 'error', 'This job was cancelled.');
  end if;
  if p_status is not null then
    select * into sn from public.statuses s where s.id = p_status and s.active and s.problem;
    if sn.id is null then
      return jsonb_build_object('ok', false, 'error', 'Choose a problem from the list.');
    end if;
  end if;
  if a.problem_status_id is not distinct from p_status then
    return jsonb_build_object('ok', true);
  end if;
  select s.name into v_old from public.statuses s where s.id = a.problem_status_id;
  v_step := app.line_step(p_line);
  update public.allocation_trucks t
     set problem_status_id = p_status,
         problem_at = case when p_status is null then null else now() end,
         -- an old problem status on the truck: its step becomes its status again
         truck_status_id = case when exists (select 1 from public.statuses s where s.id = t.truck_status_id and s.problem)
                                then (select s.id from public.statuses s where s.step = v_step) else t.truck_status_id end
   where t.id = p_line;
  insert into public.truck_steps (line_id, truck_id, date, base_id, kind, at, source, by_name, note)
  values (a.id, a.truck_id, a.date, a.base_id, case when p_status is null then 'problem_cleared' else 'problem' end, now(), 'staff',
          (select p.full_name from public.profiles p where p.id = auth.uid()),
          coalesce(sn.name, v_old));
  return jsonb_build_object('ok', true);
end
$$;
revoke all on function public.set_truck_problem(uuid, uuid) from public, anon;
grant execute on function public.set_truck_problem(uuid, uuid) to authenticated;

-- A job's status: a step moves every truck forward to it (never back); a problem goes on every truck;
-- Completed finishes the trucks. Copied from 20261210000600_truck_status.sql with those changes.
create or replace function public.set_job_status(p_job uuid, p_status uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  j  public.allocation_jobs;
  so text;
  sn public.statuses;
  x  record;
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

  if sn.step is not null then
    for x in
      select a.id from public.allocation_trucks a
       where a.job_id = p_job and a.status = 'active' and a.finished_at is null
         and app.step_rank(app.line_step(a.id)) < app.step_rank(sn.step)
    loop
      perform app.put_step(x.id, sn.step, now(), 'staff', null, null, 'Whole job');
    end loop;
    if not exists (select 1 from public.allocation_trucks a where a.job_id = p_job and a.status = 'active') then
      update public.allocation_jobs set status_id = p_status where id = p_job;
    end if;
    perform app.sync_job_status(p_job);
  elsif sn.problem then
    for x in
      select a.id from public.allocation_trucks a
       where a.job_id = p_job and a.status = 'active' and a.finished_at is null
         and a.problem_status_id is distinct from p_status
    loop
      perform public.set_truck_problem(x.id, p_status);
    end loop;
  else
    update public.allocation_jobs set status_id = p_status where id = p_job;
    update public.allocation_trucks a set truck_status_id = null
     where a.job_id = p_job and a.truck_status_id is not null and a.finished_at is null;
    if sn.name = 'Completed' then
      update public.allocation_trucks a set finished_at = now(), finished_how = 'job_completed'
       where a.job_id = p_job and a.status = 'active' and a.finished_at is null;
    end if;
  end if;
  insert into public.allocation_changes (date, base_id, job_id, kind, detail)
  values (j.date, j.base_id, j.id, 'status_changed',
          case when sn.problem then 'Problem on every truck: ' || sn.name
               else 'Status: ' || coalesce(so, '—') || ' → ' || sn.name end);
  return jsonb_build_object('ok', true);
end
$$;

-- ===========================================================================
-- 6. GPS: steps from site visits
-- ===========================================================================
-- The sites that matter for a truck line.
--   exact   the job's exact sites, else its To place's sites
--   client  the job client's sites (gate / yard), for when there is no exact site
--   loading the From place's sites, else every loading site
--   queue   the job client's queue sites
create or replace function app.line_sites(p_line uuid, out exact bigint[], out client bigint[], out loading bigint[], out queue bigint[])
language sql stable security definer set search_path = ''
as $$
  with l as (
    select a.id, j.id as job_id, j.client_id, j.from_place_id, j.to_place_id
      from public.allocation_trucks a join public.allocation_jobs j on j.id = a.job_id where a.id = p_line
  ), js as (
    select coalesce(array_agg(s.wialon_geofence_id), '{}') ids from public.allocation_job_sites s, l where s.job_id = l.job_id
  ), tp as (
    select coalesce(array_agg(g.wialon_geofence_id), '{}') ids from public.place_geofences g, l where g.place_id = l.to_place_id
  ), fp as (
    select coalesce(array_agg(g.wialon_geofence_id), '{}') ids from public.place_geofences g, l where g.place_id = l.from_place_id
  )
  select case when cardinality(js.ids) > 0 then js.ids else tp.ids end,
         (select coalesce(array_agg(c.wialon_geofence_id), '{}') from public.client_geofences c, l
           where c.client_id = l.client_id and c.role = 'site'),
         case when cardinality(fp.ids) > 0 then fp.ids
              else (select coalesce(array_agg(g.wialon_id), '{}') from public.gps_geofences g where g.site_type = 'loading') end,
         (select coalesce(array_agg(c.wialon_geofence_id), '{}') from public.client_geofences c, l
           where c.client_id = l.client_id and c.role = 'queue')
    from js, tp, fp
$$;

-- Visits of a truck since a time: only visits to geofences that still have the visit's name, with
-- left = null while the truck is still inside.
create or replace function app.truck_visits_since(p_truck uuid, p_since timestamptz)
returns table (geofence_id bigint, name text, site_type text, arrived_at timestamptz, left_at timestamptz, inside interval)
language sql stable security definer set search_path = ''
as $$
  select v.geofence_id, v.geofence_name, g.site_type, v.arrived_at,
         case when v.ongoing then null else v.left_at end,
         (case when v.ongoing then greatest(v.left_at, now()) else v.left_at end) - v.arrived_at
    from public.site_visits v
    join public.gps_geofences g on g.wialon_id = v.geofence_id and g.name = v.geofence_name
   where v.truck_id = p_truck
     and (case when v.ongoing then greatest(v.left_at, now()) else v.left_at end) >= p_since
   order by v.arrived_at
$$;

-- The customer sites GPS may use for a line: its exact sites; else the client's sites, but only when exactly
-- one of them was visited for 10 minutes or more (several = "check", never guessed).
create or replace function app.line_customer_sites(p_line uuid, p_since timestamptz) returns bigint[]
language plpgsql stable security definer set search_path = ''
as $$
declare
  s     record;
  v_hit bigint[];
  v_tr  uuid;
begin
  select * into s from app.line_sites(p_line);
  if cardinality(s.exact) > 0 then
    return s.exact;
  end if;
  select a.truck_id into v_tr from public.allocation_trucks a where a.id = p_line;
  select coalesce(array_agg(distinct v.geofence_id), '{}') into v_hit
    from app.truck_visits_since(v_tr, p_since) v
   where v.geofence_id = any (s.client) and v.inside >= app.min_inside();
  return case when cardinality(v_hit) = 1 then v_hit else '{}'::bigint[] end;
end
$$;

-- Steps from GPS for one line. Returns how many steps it set.
create or replace function app.gps_steps_for_line(p_line uuid) returns int
language plpgsql security definer set search_path = ''
as $$
declare
  a      public.allocation_trucks;
  s      record;
  v      record;
  v_cs   bigint[];
  v_rank int;
  v_t    timestamptz;
  v_mid  timestamptz;
  v_n    int := 0;
  v_min  interval := app.min_inside();
begin
  select * into a from public.allocation_trucks where id = p_line;
  v_mid := a.date::timestamp at time zone 'Africa/Nairobi';
  v_t := coalesce(a.step_at, v_mid);
  v_rank := app.step_rank(app.line_step(p_line));
  select * into s from app.line_sites(p_line);
  v_cs := app.line_customer_sites(p_line, v_mid);

  for v in select * from app.truck_visits_since(a.truck_id, v_t) loop
    exit when v_rank >= 7;
    continue when v.inside < v_min;
    if v.geofence_id = any (v_cs) then
      if v_rank < 4 then
        perform app.put_step(p_line, 'arrived', greatest(v.arrived_at, v_t), 'gps', v.geofence_id, v.name);
        v_t := greatest(v.arrived_at, v_t); v_rank := 4; v_n := v_n + 1;
      end if;
      if v_rank in (4, 5) and v.left_at is not null and v.left_at >= v_t then
        if v_rank = 4 then
          perform app.put_step(p_line, 'offloaded', v.left_at, 'gps', v.geofence_id, v.name, 'GPS: left the client');
          v_n := v_n + 1;
        end if;
        perform app.put_step(p_line, 'on_way_back', v.left_at, 'gps', v.geofence_id, v.name);
        v_t := v.left_at; v_rank := 6; v_n := v_n + 1;
      end if;
    elsif v.geofence_id = any (s.loading) and v_rank <= 2 then
      if v_rank < 2 then
        perform app.put_step(p_line, 'loading', greatest(v.arrived_at, v_t), 'gps', v.geofence_id, v.name);
        v_t := greatest(v.arrived_at, v_t); v_rank := 2; v_n := v_n + 1;
      end if;
      if v.left_at is not null and v.left_at >= v_t then
        perform app.put_step(p_line, 'on_way', v.left_at, 'gps', v.geofence_id, v.name);
        v_t := v.left_at; v_rank := 3; v_n := v_n + 1;
      end if;
    elsif v.site_type = 'yard' and v_rank in (5, 6) and v.arrived_at >= v_t then
      perform app.put_step(p_line, 'back_in_yard', v.arrived_at, 'gps', v.geofence_id, v.name);
      v_t := v.arrived_at; v_rank := 7; v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end
$$;

-- Called at the end of every gps-sync run (service role only). For each truck, its latest open line:
-- not cancelled or completed, not a shunting job, allocated from the tracking start; a line still at
-- Allocated only on today's or yesterday's allocation (an old unused line never starts moving).
create or replace function public.apply_gps_steps() returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  x     record;
  v_n   int := 0;
  v_l   int := 0;
begin
  perform set_config('app.gps_steps', 'on', true);
  for x in
    select distinct on (a.truck_id) a.id
      from public.allocation_trucks a
      join public.allocation_jobs j on j.id = a.job_id
      join public.job_types jt on jt.id = j.job_type_id
      left join public.statuses s on s.id = j.status_id
     where a.status = 'active' and a.finished_at is null
       and a.date >= app.tracking_start() and a.date between app.today() - 14 and app.today()
       and coalesce(s.name, '') not in ('Cancelled', 'Completed', 'Replaced')
       and not jt.is_shunting
       and (a.date >= app.today() - 1 or app.step_rank(app.line_step(a.id)) >= 2)
     order by a.truck_id, a.date desc, app.slot_rank(a.slot) desc
  loop
    v_l := v_l + 1;
    v_n := v_n + app.gps_steps_for_line(x.id);
  end loop;
  perform set_config('app.gps_steps', 'off', true);
  return jsonb_build_object('ok', true, 'lines', v_l, 'steps', v_n);
end
$$;
revoke all on function public.apply_gps_steps() from public, anon, authenticated;
grant execute on function public.apply_gps_steps() to service_role;

-- ===========================================================================
-- 7. Still out: trucks that left and are not back
-- ===========================================================================
create or replace function app.open_lines(p_truck uuid, p_before date)
returns table (line_id uuid, date date, base_id text, job_id uuid, client_id uuid, to_place_id uuid, job_file text, step text, step_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select a.id, a.date, a.base_id, a.job_id, j.client_id, j.to_place_id, a.job_file, app.line_step(a.id), a.step_at
    from public.allocation_trucks a
    join public.allocation_jobs j on j.id = a.job_id
    join public.job_types jt on jt.id = j.job_type_id
    left join public.statuses s on s.id = j.status_id
   where a.truck_id = p_truck and a.status = 'active' and a.finished_at is null
     and a.date < p_before and a.date >= app.tracking_start() and a.date >= p_before - 30
     and coalesce(s.name, '') not in ('Cancelled', 'Completed', 'Replaced')
     and not jt.is_shunting
     and app.step_rank(app.line_step(a.id)) between 2 and 6
$$;

-- Saving an allocation: the Stage 2 save is kept as it is (moved to app.allocation_plan_stage2); this one
-- first asks about trucks still out from an earlier day, then applies the answers:
--   "yard"  the earlier line gets Back in Yard now
--   "move"  the earlier line is finished as moved; the new line carries its step when it is the same work
--           (same client and the same Job File, or the same client and To place)
alter function public.save_allocation_plan(jsonb) rename to allocation_plan_stage2;
alter function public.allocation_plan_stage2(jsonb) set schema app;
revoke all on function app.allocation_plan_stage2(jsonb) from public, anon, authenticated;

create or replace function public.save_allocation_plan(p jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_date   date;
  v_ans    jsonb := coalesce(p -> 'still_out', '{}'::jsonb);
  v_ask    jsonb := '[]'::jsonb;
  v_todo   jsonb := '[]'::jsonb;
  r        jsonb;
  x        record;
  n        record;
  v_label  text;
begin
  begin
    v_date := (p ->> 'date')::date;
  exception when others then
    v_date := null;
  end;

  if v_date is not null and app.can_write_allocations(p ->> 'base_id', v_date) then
    for x in
      select distinct o.*, k.plate, k.id as truck_id, c.name as client
        from jsonb_array_elements(coalesce(p -> 'jobs', '[]'::jsonb)) jj
        cross join lateral jsonb_array_elements(coalesce(jj -> 'trucks', '[]'::jsonb)) tt
        join public.trucks k on k.id = nullif(tt ->> 'truck_id', '')::uuid
        cross join lateral app.open_lines(k.id, v_date) o
        left join public.clients c on c.id = o.client_id
       where not coalesce((jj ->> 'removed')::boolean, false)
    loop
      if v_ans ->> x.line_id::text in ('yard', 'move') then
        v_todo := v_todo || jsonb_build_object('line_id', x.line_id, 'truck_id', x.truck_id, 'answer', v_ans ->> x.line_id::text,
                                               'client_id', x.client_id, 'to_place_id', x.to_place_id, 'job_file', x.job_file,
                                               'step', x.step, 'step_at', x.step_at, 'date', x.date, 'plate', x.plate);
      else
        v_ask := v_ask || jsonb_build_object('line_id', x.line_id, 'truck_id', x.truck_id, 'plate', x.plate, 'date', x.date,
                                             'step', x.step, 'step_label', app.step_label(x.step), 'step_at', x.step_at,
                                             'client', x.client, 'job_file', x.job_file);
      end if;
    end loop;
    if jsonb_array_length(v_ask) > 0 then
      return jsonb_build_object('ok', false, 'still_out', v_ask, 'errors', (
        select jsonb_agg(jsonb_build_object('code', 'still_out', 'field', 'truck', 'message',
               (e ->> 'plate') || ' is still out from ' || to_char((e ->> 'date')::date, 'DD/MM') || ' (' || (e ->> 'step_label') || '). Back in yard, or move it to this job?'))
          from jsonb_array_elements(v_ask) e));
    end if;
  end if;

  r := app.allocation_plan_stage2(p);
  if not coalesce((r ->> 'ok')::boolean, false) then
    return r;
  end if;

  -- a truck added now to a job that has moved on (e.g. Loading) starts at Allocated; the job follows it
  for x in
    select a.id, a.job_id from public.allocation_trucks a
      join public.allocation_jobs j on j.id = a.job_id
      join public.statuses s on s.id = j.status_id
     where a.job_id in (select (e #>> '{}')::uuid from jsonb_array_elements(r -> 'job_ids') e where e <> 'null'::jsonb)
       and a.status = 'active' and a.created_at = now() and j.created_at < now() and a.truck_status_id is null
       and app.step_rank(s.step) > 1
  loop
    update public.allocation_trucks t set truck_status_id = (select s.id from public.statuses s where s.step = 'allocated') where t.id = x.id;
    perform app.sync_job_status(x.job_id);
  end loop;

  for x in select t.value as e from jsonb_array_elements(v_todo) t loop
    select a.id, a.job_id, j.client_id, j.to_place_id, a.job_file into n
      from public.allocation_trucks a join public.allocation_jobs j on j.id = a.job_id
     where a.truck_id = (x.e ->> 'truck_id')::uuid and a.date = v_date and a.base_id = p ->> 'base_id' and a.status = 'active'
     order by a.created_at desc limit 1;
    v_label := to_char(v_date, 'DD/MM');
    if x.e ->> 'answer' = 'yard' then
      perform app.put_step((x.e ->> 'line_id')::uuid, 'back_in_yard', now(), 'staff', null, null,
                           'Marked back in yard when put on the ' || v_label || ' allocation');
    else
      update public.allocation_trucks t set finished_at = now(), finished_how = 'moved', moved_to_line = n.id
       where t.id = (x.e ->> 'line_id')::uuid;
      insert into public.truck_steps (line_id, truck_id, date, base_id, kind, at, source, by_name, note)
      select a.id, a.truck_id, a.date, a.base_id, 'moved', now(), 'staff',
             (select p2.full_name from public.profiles p2 where p2.id = auth.uid()),
             'Moved to the ' || v_label || ' allocation (' || coalesce((select c.name from public.clients c where c.id = n.client_id), 'job') || ')'
        from public.allocation_trucks a where a.id = (x.e ->> 'line_id')::uuid;
      perform app.sync_job_status((select a.job_id from public.allocation_trucks a where a.id = (x.e ->> 'line_id')::uuid));
      -- the same work carries on: the new line starts at the step the truck is at
      if n.id is not null and n.client_id is not null and n.client_id = (x.e ->> 'client_id')::uuid
         and ((n.job_file is not null and n.job_file = x.e ->> 'job_file')
              or (n.to_place_id is not null and n.to_place_id = (x.e ->> 'to_place_id')::uuid))
         and app.step_rank(x.e ->> 'step') > app.step_rank(app.line_step(n.id)) then
        update public.allocation_trucks t
           set truck_status_id = (select s.id from public.statuses s where s.step = x.e ->> 'step'),
               step_at = (x.e ->> 'step_at')::timestamptz
         where t.id = n.id;
        insert into public.truck_steps (line_id, truck_id, date, base_id, kind, step, at, source, by_name, note)
        select a.id, a.truck_id, a.date, a.base_id, 'carried', x.e ->> 'step', coalesce((x.e ->> 'step_at')::timestamptz, now()), 'staff',
               (select p2.full_name from public.profiles p2 where p2.id = auth.uid()),
               'Carried on from ' || to_char((x.e ->> 'date')::date, 'DD/MM') || ' (' || app.step_label(x.e ->> 'step') || ')'
          from public.allocation_trucks a where a.id = n.id;
        perform app.sync_job_status(n.job_id);
      end if;
    end if;
  end loop;
  return r;
end
$$;
revoke all on function public.save_allocation_plan(jsonb) from public, anon;
grant execute on function public.save_allocation_plan(jsonb) to authenticated;

-- ===========================================================================
-- 8. Reading progress: the day's trucks and those still out, with steps, hints and time at the client
-- ===========================================================================
create or replace function public.truck_progress(p_date date, p_base text)
returns table (
  line_id uuid, truck_id uuid, plate text, line_date date, slot text, job_id uuid, client text, job_file text,
  step text, step_at timestamptz, problem text, finished_at timestamptz, finished_how text, moved_to date,
  still_out boolean, steps jsonb, hints text[], queue_hours numeric, inside_hours numeric, site_time_source text,
  site_name text, can_move boolean
)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  l        record;
  s        record;
  v_cs     bigint[];
  v_mid    timestamptz;
  v_end    timestamptz;
  v_hint   text[];
  v_q      numeric;
  v_in     numeric;
  v_src    text;
  v_site   text;
  v_known  bigint[];
  v_arr    timestamptz;
  v_off    timestamptz;
  x        record;
begin
  if not (app.is_active_user() and app.can_read_date(p_date) and app.base_ok(p_base)) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  for l in
    select a.*, k.plate, j.client_id, c.name as client_name, sp.name as problem_name,
           (a.date < p_date) as out_flag, j.status_id as job_status, mv.date as moved_date
      from public.allocation_trucks a
      join public.allocation_jobs j on j.id = a.job_id
      join public.trucks k on k.id = a.truck_id
      left join public.clients c on c.id = j.client_id
      left join public.statuses sp on sp.id = a.problem_status_id
      left join public.allocation_trucks mv on mv.id = a.moved_to_line
      left join public.statuses js on js.id = j.status_id
     where a.base_id = p_base and a.status = 'active' and coalesce(js.name, '') <> 'Cancelled'
       and (a.date = p_date
            or (a.id in (select o.line_id from app.open_lines(a.truck_id, p_date) o)))
     order by a.date, k.plate
  loop
    v_mid := l.date::timestamp at time zone 'Africa/Nairobi';
    v_end := coalesce(l.finished_at, now());
    select * into s from app.line_sites(l.id);
    v_cs := app.line_customer_sites(l.id, v_mid);
    v_known := v_cs || s.loading || s.queue || s.client;
    v_hint := '{}';
    v_q := null; v_in := null; v_src := null; v_site := null;

    -- time in the queue and inside the client's site (GPS)
    select sum(extract(epoch from least(coalesce(v.left_at, now()), v_end) - greatest(v.arrived_at, v_mid)) / 3600)
             filter (where v.geofence_id = any (s.queue)),
           sum(extract(epoch from least(coalesce(v.left_at, now()), v_end) - greatest(v.arrived_at, v_mid)) / 3600)
             filter (where v.geofence_id = any (v_cs)),
           max(v.name) filter (where v.geofence_id = any (v_cs))
      into v_q, v_in, v_site
      from app.truck_visits_since(l.truck_id, v_mid) v
     where v.inside >= app.min_inside() and v.arrived_at < v_end
       and (v.geofence_id = any (s.queue) or v.geofence_id = any (v_cs));
    if v_in is not null then
      v_src := 'gps';
    else
      -- from the steps people tapped
      select max(t.at) filter (where t.step = 'arrived'), max(t.at) filter (where t.step = 'offloaded')
        into v_arr, v_off
        from public.truck_steps t where t.line_id = l.id and t.kind = 'step' and t.voided_at is null;
      if v_arr is not null and v_off is not null and v_off > v_arr then
        v_in := extract(epoch from v_off - v_arr) / 3600;
        v_src := 'staff';
      end if;
    end if;

    -- hints for a truck still on its job
    if l.finished_at is null then
      if cardinality(s.exact) = 0 and cardinality(v_cs) = 0 then
        select array_agg(distinct v.name order by v.name) into v_hint
          from app.truck_visits_since(l.truck_id, v_mid) v
         where v.geofence_id = any (s.client) and v.inside >= app.min_inside();
        if cardinality(v_hint) > 1 then
          v_hint := array['Check: visited ' || cardinality(v_hint) || ' of the client''s sites (' || array_to_string(v_hint, ', ') || '). Pick the exact site.'];
        else
          v_hint := '{}';
        end if;
      end if;
      for x in
        select v.* from app.truck_visits_since(l.truck_id, greatest(v_mid, coalesce(l.step_at, v_mid))) v
         where v.geofence_id = any (s.queue) and v.left_at is null
         order by v.arrived_at desc limit 1
      loop
        v_hint := v_hint || ('Waiting outside ' || x.name || ' since ' || to_char(x.arrived_at at time zone 'Africa/Nairobi', 'HH24:MI'));
      end loop;
      for x in
        select v.* from app.truck_visits_since(l.truck_id, greatest(v_mid, coalesce(l.step_at, v_mid))) v
         where v.inside >= app.min_inside() and not (v.geofence_id = any (v_known))
           and (v.site_type = 'customer' or exists (select 1 from public.client_geofences c where c.wialon_geofence_id = v.geofence_id))
         order by v.arrived_at desc limit 1
      loop
        v_hint := v_hint || ('Stopped at ' || x.name || ' (not on this job) '
                   || case when x.left_at is null then 'since ' || to_char(x.arrived_at at time zone 'Africa/Nairobi', 'HH24:MI')
                           else to_char(x.arrived_at at time zone 'Africa/Nairobi', 'HH24:MI') || '–' || to_char(x.left_at at time zone 'Africa/Nairobi', 'HH24:MI') end);
      end loop;
      for x in
        select g.* from public.gps_stops g
         where g.truck_id = l.truck_id and g.minutes >= 30 and coalesce(cardinality(g.geofence_ids), 0) = 0
           and g.ended_at >= greatest(v_mid, coalesce(l.step_at, v_mid))
         order by g.started_at desc limit 1
      loop
        v_hint := v_hint || ('Stopped ' || case when x.minutes >= 120 then round(x.minutes / 60.0, 1) || ' h' else x.minutes || ' min' end
                   || ' at ' || coalesce(nullif(x.place, ''), 'an unknown place') || ' (no site) from '
                   || to_char(x.started_at at time zone 'Africa/Nairobi', 'HH24:MI'));
      end loop;
    end if;

    line_id := l.id; truck_id := l.truck_id; plate := l.plate; line_date := l.date; slot := l.slot;
    job_id := l.job_id; client := l.client_name; job_file := l.job_file;
    step := app.line_step(l.id); step_at := l.step_at; problem := l.problem_name;
    finished_at := l.finished_at; finished_how := l.finished_how; moved_to := l.moved_date;
    still_out := l.out_flag;
    steps := (select coalesce(jsonb_agg(jsonb_build_object('kind', t.kind, 'step', t.step, 'at', t.at, 'source', t.source,
                                                           'by', t.by_name, 'site', t.site_name, 'note', t.note, 'reason', t.reason)
                                        order by t.at, t.created_at), '[]'::jsonb)
                from public.truck_steps t where t.line_id = l.id and t.voided_at is null);
    hints := v_hint;
    queue_hours := round(v_q, 1); inside_hours := round(v_in, 1); site_time_source := v_src; site_name := v_site;
    can_move := app.can_move_line(l.base_id, l.date);
    return next;
  end loop;
end
$$;
revoke all on function public.truck_progress(date, text) from public, anon;
grant execute on function public.truck_progress(date, text) to authenticated;
