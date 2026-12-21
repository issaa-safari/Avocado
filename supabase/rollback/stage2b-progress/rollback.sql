-- Rollback of Stage 2B (20261224000100_truck_progress). Run in one transaction:
--   psql "$DB" -v ON_ERROR_STOP=1 --single-transaction -f supabase/rollback/stage2b-progress/rollback.sql
-- Nothing is deleted: the step history moves to the schema rollback_stage2b with its rows, and the trucks'
-- progress columns (step time, problem, finished, moved to) are copied there first.
-- Each truck keeps the status it has now (truck_status_id is older than Stage 2B), including Back in Yard,
-- which stays in the status list (trucks may hold it).
-- Then: deploy supabase/rollback/stage2b-progress/gps-sync-index.before.ts as gps-sync, and the Stage 2 app.

create schema rollback_stage2b;
revoke all on schema rollback_stage2b from public, anon, authenticated;

create table rollback_stage2b.allocation_truck_progress as
  select id, job_id, date, base_id, step_at, problem_status_id, problem_at, finished_at, finished_how, moved_to_line
    from public.allocation_trucks
   where step_at is not null or problem_status_id is not null or finished_at is not null;
create table rollback_stage2b.statuses_steps as select id, name, step, problem from public.statuses;

-- the step history moves out of public with its rows (its audit history stays)
drop policy truck_steps_read on public.truck_steps;
drop trigger audit on public.truck_steps;
drop trigger audit_delete on public.truck_steps;
alter table public.truck_steps set schema rollback_stage2b;
alter table app.progress_settings set schema rollback_stage2b;

-- functions
drop function public.truck_progress(date, text);
drop function public.save_allocation_plan(jsonb);
alter function app.allocation_plan_stage2(jsonb) set schema public;
alter function public.allocation_plan_stage2(jsonb) rename to save_allocation_plan;
revoke all on function public.save_allocation_plan(jsonb) from public, anon;
grant execute on function public.save_allocation_plan(jsonb) to authenticated;
drop function app.open_lines(uuid, date);
drop function public.apply_gps_steps();
drop function app.gps_steps_for_line(uuid);
drop function app.line_customer_sites(uuid, timestamptz);
drop function app.truck_visits_since(uuid, timestamptz);
drop function app.line_sites(uuid);
drop function public.set_truck_problem(uuid, uuid);
drop function public.set_truck_step(uuid, text, timestamptz, text);
drop function app.can_move_line(text, date);
drop function app.put_step(uuid, text, timestamptz, text, bigint, text, text, text);
drop function app.sync_job_status(uuid);
drop function app.line_step(uuid);
drop function app.min_inside();
drop function app.tracking_start();
drop function app.step_label(text);
drop function app.step_rank(text);

-- set_job_status as it was (copied from 20261210000600_truck_status.sql)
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

-- audit triggers as they were (every change logged)
drop trigger audit on public.allocation_trucks;
create trigger audit after insert or update or delete on public.allocation_trucks for each row execute function app.audit();
drop trigger audit on public.allocation_jobs;
create trigger audit after insert or update or delete on public.allocation_jobs for each row execute function app.audit();

-- columns
drop index public.allocation_trucks_open_idx;
alter table public.allocation_trucks drop constraint allocation_trucks_finished_check;
alter table public.allocation_trucks
  drop column step_at, drop column problem_status_id, drop column problem_at,
  drop column finished_at, drop column finished_how, drop column moved_to_line;
alter table public.statuses drop column step, drop column problem;
