-- Faster Home (22/12/2026): the Home "to check" badge reads a saved count instead of working out all of Job control on
-- every visit (that took 120-260 ms of CPU per Home load and can hit the Cloudflare Worker limit, error 1102).
--
-- The count is the same calculation as the Job control page: it is saved whenever Job control is opened, and refreshed
-- after the Home page has been sent when it is older than 15 minutes. One row. Read and saved by job control only.
-- Worked-out numbers, not people's changes: no audit trigger (like the Ethos and GPS copies). No data is changed.

create table public.job_control_snapshot (
  id smallint primary key default 1 check (id = 1),
  to_check int not null check (to_check >= 0),
  sections jsonb not null default '{}'::jsonb,
  computed_at timestamptz not null default now(),
  computed_by uuid references auth.users (id) on delete set null
);
alter table public.job_control_snapshot enable row level security;
create policy job_control_snapshot_read on public.job_control_snapshot for select to authenticated
  using ((select app.has_perm('job_control')));
revoke all on public.job_control_snapshot from anon;
revoke insert, update, delete on public.job_control_snapshot from authenticated;
grant select on public.job_control_snapshot to authenticated;

-- Save the count (job control only). Keeps the newest: an older calculation never replaces a newer one.
create or replace function public.job_control_snapshot_save(p_to_check int, p_sections jsonb, p_computed_at timestamptz)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.require_job_control();
  if p_to_check is null or p_to_check < 0 or p_computed_at is null or p_computed_at > now() + interval '5 minutes' then
    raise exception 'Bad job control count.' using errcode = '22023';
  end if;
  insert into public.job_control_snapshot (id, to_check, sections, computed_at, computed_by)
  values (1, p_to_check, coalesce(p_sections, '{}'::jsonb), p_computed_at, (select auth.uid()))
  on conflict (id) do update
    set to_check = excluded.to_check, sections = excluded.sections, computed_at = excluded.computed_at, computed_by = excluded.computed_by
    where public.job_control_snapshot.computed_at <= excluded.computed_at;
end
$$;
revoke all on function public.job_control_snapshot_save(int, jsonb, timestamptz) from public, anon;
grant execute on function public.job_control_snapshot_save(int, jsonb, timestamptz) to authenticated;
