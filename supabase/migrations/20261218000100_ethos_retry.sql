-- Ethos: Sales Orders the sync could not read are kept here and tried again.
--
-- ethos-sync reads each changed Sales Order in full (for its item lines). A read that still fails
-- after two retries is saved here instead of being dropped; the next run tries these first.
--   state 'retry'      tried again on the next run; after 10 failed runs, once a day only
--   state 'not_found'  Ethos answered 404 (deleted): not tried again, unless the order shows up
--                      in Ethos's change list again
-- Written only by ethos-sync (service role). Readable only with job_control, like the other
-- Ethos tables. A sync table: no audit trigger (the audit log is for people's changes).

create table public.ethos_retry (
  name            text primary key,
  state           text not null default 'retry' check (state in ('retry', 'not_found')),
  failed_runs     int not null default 1,
  first_failed_at timestamptz not null default now(),
  last_failed_at  timestamptz not null default now(),
  next_try_at     timestamptz,
  last_error      text
);

alter table public.ethos_retry enable row level security;
create policy ethos_retry_read on public.ethos_retry for select to authenticated using ((select app.has_perm('job_control')));
grant select on public.ethos_retry to authenticated;
grant all on public.ethos_retry to service_role;
