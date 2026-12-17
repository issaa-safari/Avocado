-- Phase 4: PDF reports.
-- PDFs are stored in a private Storage bucket "reports". Only the server (service
-- role) reads or writes the files; people open them through
-- https://ops.autotrucks.co.ke/r/<report id>, which works for 7 days.

-- Managers may create reports for any base (read-only role otherwise).
drop policy if exists reports_insert on public.reports;
create policy reports_insert on public.reports for insert to authenticated
  with check (
    app.is_admin()
    or (app.my_role() = 'manager' and app.is_active_user())
    or (app.is_staff() and base_id = app.my_base() and app.staff_can_read_date(date) and date <= app.today() + 1)
  );

create index if not exists reports_created_idx on public.reports (created_at desc);

-- How long a shared link works.
create or replace function app.report_link_valid(p_created timestamptz) returns boolean
language sql stable set search_path = ''
as $$ select p_created > now() - interval '7 days' $$;

-- Storage bucket (skipped where Storage isn't installed, e.g. the plain-Postgres test database).
do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('reports', 'reports', false, 10485760, array['application/pdf'])
    on conflict (id) do update
      set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
  end if;
end
$$;
