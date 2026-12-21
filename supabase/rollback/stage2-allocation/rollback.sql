-- Rollback of Stage 2 (20261223000100_allocation_stage2). Run in one transaction:
--   psql "$DB" -v ON_ERROR_STOP=1 --single-transaction -f supabase/rollback/stage2-allocation/rollback.sql
-- Nothing is deleted: what people entered with Stage 2 is copied (or moved) to the schema
-- rollback_stage2 first: job sites, note picks, the trucks' "no Job File" reasons, client-not-known jobs.
-- Job Files set on trucks stay as they are (that column is older than Stage 2).
-- Afterwards the app must be the Stage 1B version (the Stage 2 screens call the new functions).

create schema rollback_stage2;
revoke all on schema rollback_stage2 from public, anon, authenticated;

create table rollback_stage2.allocation_truck_states as
  select id, job_id, date, base_id, job_file_state from public.allocation_trucks where job_file_state is not null;
create table rollback_stage2.allocation_job_unknown as
  select id, date, base_id, client_unknown, instruction_by from public.allocation_jobs where client_unknown or instruction_by is not null;

-- tables move out of public with their rows (and keep their audit history)
drop policy allocation_job_sites_read on public.allocation_job_sites;
drop policy allocation_job_sites_write on public.allocation_job_sites;
drop policy allocation_note_picks_read on public.allocation_note_picks;
drop policy allocation_note_picks_write on public.allocation_note_picks;
drop trigger audit on public.allocation_job_sites;
drop trigger audit on public.allocation_note_picks;
alter table public.allocation_job_sites set schema rollback_stage2;
alter table public.allocation_note_picks set schema rollback_stage2;

-- rules and functions
drop trigger job_file_rule on public.allocation_trucks;
drop trigger owner_rule on public.allocation_jobs;
drop function app.allocation_trucks_job_file();
drop function app.allocation_jobs_owner();
drop function public.allocation_flags(date, date);
drop function public.save_allocation_plan(jsonb);
drop function public.set_usual_crew(uuid, uuid, uuid);
drop function public.truck_crew_suggestions(uuid[]);
drop function public.set_note_pick(uuid, text, text, boolean);
drop function public.line_note_options(uuid, boolean);
drop function public.owner_open_files();
drop function public.job_file_find(text, uuid);
drop function public.set_job_file_state(uuid, text, boolean);
drop function app.require_job_file_reader();
drop function app.file_owner_problem(text, uuid);
drop function app.file_owner_clients(text);

-- columns (copied above)
alter table public.allocation_jobs drop constraint allocation_jobs_client_unknown_check;
alter table public.allocation_jobs drop column client_unknown, drop column instruction_by;
alter table public.allocation_trucks drop constraint allocation_trucks_file_or_state;
alter table public.allocation_trucks drop column job_file_state;

-- set_job_file as it was before Stage 2 (20261220000100_ethos_mapping.sql)
create or replace function public.set_job_file(p_line uuid, p_job_file text, p_whole_job boolean default false)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  a public.allocation_trucks;
  v_file text := nullif(upper(trim(coalesce(p_job_file, ''))), '');
  r record;
  n int := 0;
begin
  select * into a from public.allocation_trucks t where t.id = p_line and t.status = 'active';
  if a.id is null then
    return jsonb_build_object('ok', false, 'error', 'This truck is no longer on the job. Reload the page.');
  end if;
  if not (app.can_write_allocations(a.base_id, a.date) or app.has_perm('job_control')) then
    return jsonb_build_object('ok', false, 'error', 'You can''t change allocations for this base on this date.');
  end if;
  if v_file is not null then
    v_file := coalesce(app.job_file_current(v_file), v_file);
  end if;
  if v_file is not null and not exists (select 1 from public.ethos_sales_orders o where o.name = v_file and o.docstatus = 1) then
    return jsonb_build_object('ok', false, 'error', 'Job File ' || v_file || ' was not found in Ethos.');
  end if;
  for r in
    select t.id, t.job_file, k.plate from public.allocation_trucks t join public.trucks k on k.id = t.truck_id
     where t.status = 'active' and (t.id = p_line or (p_whole_job and t.job_id = a.job_id))
       and t.job_file is distinct from v_file
  loop
    update public.allocation_trucks t set job_file = v_file, updated_at = now() where t.id = r.id;
    insert into public.allocation_changes (date, base_id, job_id, allocation_truck_id, kind, detail)
    values (a.date, a.base_id, a.job_id, r.id, 'job_file_changed',
            r.plate || ': Job File ' || coalesce(r.job_file, 'none') || ' → ' || coalesce(v_file, 'none'));
    n := n + 1;
  end loop;
  return jsonb_build_object('ok', true, 'changed', n, 'job_file', v_file);
end
$$;
revoke all on function public.set_job_file(uuid, text, boolean) from public, anon;
grant execute on function public.set_job_file(uuid, text, boolean) to authenticated;
