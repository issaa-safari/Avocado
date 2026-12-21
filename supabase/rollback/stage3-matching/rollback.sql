-- Rollback of Stage 3 (20261227000100_ethos_matching.sql). Run as one transaction.
-- Nothing is deleted: links, their history and the run log move to the schema rollback_stage3.
-- Job Files that job control confirmed onto allocations stay on the allocations (they are people's decisions,
-- each in the audit log); the cargo-owner rule still checks them.
begin;

do $$
begin
  if exists (select from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname in ('ethos-match', 'ethos-match-night');
  end if;
end
$$;

create schema if not exists rollback_stage3;
revoke all on schema rollback_stage3 from public, anon, authenticated;

drop trigger if exists track on public.ethos_links;
drop trigger if exists set_updated_at on public.ethos_links;
drop trigger if exists audit on public.ethos_links;
drop policy if exists ethos_links_read on public.ethos_links;
drop policy if exists ethos_link_history_read on public.ethos_link_history;
alter table public.ethos_links set schema rollback_stage3;
alter table public.ethos_link_history set schema rollback_stage3;
alter table app.match_runs set schema rollback_stage3;
revoke all on rollback_stage3.ethos_links, rollback_stage3.ethos_link_history, rollback_stage3.match_runs from public, anon, authenticated;

drop function if exists public.ethos_link_list(date, date);
drop function if exists public.truck_day_match_list(date, date);
drop function if exists public.ethos_link_line_options(uuid);
drop function if exists public.ethos_match_now(date, date);
drop function if exists public.ethos_link_reset(uuid);
drop function if exists public.ethos_link_reject(uuid, text);
drop function if exists public.ethos_link_confirm(uuid, uuid, text);
drop function if exists app.require_job_control();
drop function if exists app.ethos_match_run(text);
drop function if exists app.ethos_match_apply(date, date, text);
drop function if exists app.ethos_match_compute(date, date);
drop function if exists app.ethos_link_track();
drop function if exists app.match_gps(uuid, uuid, date, date);
drop function if exists app.match_units(uuid, date, date);
drop function if exists app.first_word(text);
drop function if exists app.slip_key(text);

commit;
