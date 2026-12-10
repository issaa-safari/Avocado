-- Row Level Security.
--
-- admin      : everything
-- manager    : read everything (all history); no writes yet (corrections approval comes later)
-- dispatcher : allocations for own base; may also enter shift reports for own base
-- clerk      : shift reports for own base
-- Staff (dispatcher, clerk) can only SEE rows dated today or yesterday (or later),
-- and only WRITE rows dated yesterday .. tomorrow. This is enforced here, in the
-- database, so it holds whatever the UI does.
--
-- Function calls are wrapped in (select ...) so Postgres evaluates them once per
-- statement instead of once per row.

create or replace function app.can_write_allocations(p_base text, p_date date) returns boolean
language sql stable security definer set search_path = ''
as $$
  select app.is_admin()
      or (app.my_role() = 'dispatcher' and p_base = app.my_base() and app.staff_can_write_date(p_date))
$$;

create or replace function app.can_write_shift(p_base text, p_date date) returns boolean
language sql stable security definer set search_path = ''
as $$
  select app.is_admin()
      or (app.my_role() in ('dispatcher', 'clerk') and p_base = app.my_base() and app.staff_can_write_date(p_date))
$$;

-- Read rule for all dated tables.
create or replace function app.can_read_date(p_date date) returns boolean
language sql stable security definer set search_path = ''
as $$
  select app.can_read_all() or (app.is_staff() and app.staff_can_read_date(p_date))
$$;

grant execute on all functions in schema app to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Grants: the anon (logged-out) role gets nothing at all.
-- ---------------------------------------------------------------------------
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
revoke all on all functions in schema public from anon;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
-- audit_log is written only by the audit trigger
revoke insert, update, delete, truncate on public.audit_log from authenticated;

alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;
alter default privileges in schema public revoke all on functions from anon;

-- ---------------------------------------------------------------------------
-- Enable RLS everywhere
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['bases', 'profiles', 'audit_log',
                           'clients', 'places', 'job_types', 'cargo_types', 'statuses',
                           'trailers', 'drivers', 'trucks',
                           'allocation_jobs', 'allocation_trucks', 'shift_reports', 'trip_lines', 'reports']
  loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end
$$;

-- ---------------------------------------------------------------------------
-- bases
-- ---------------------------------------------------------------------------
create policy bases_read on public.bases for select to authenticated
  using ((select app.is_active_user()));
create policy bases_admin on public.bases for all to authenticated
  using ((select app.is_admin())) with check ((select app.is_admin()));

-- ---------------------------------------------------------------------------
-- profiles: everyone reads their own; admin/manager read all; admin writes.
-- ---------------------------------------------------------------------------
create policy profiles_read_own on public.profiles for select to authenticated
  using (id = (select auth.uid()));
create policy profiles_read_all on public.profiles for select to authenticated
  using ((select app.can_read_all()));
create policy profiles_admin_write on public.profiles for all to authenticated
  using ((select app.is_admin())) with check ((select app.is_admin()));

-- ---------------------------------------------------------------------------
-- audit_log: admin/manager read only.
-- ---------------------------------------------------------------------------
create policy audit_read on public.audit_log for select to authenticated
  using ((select app.can_read_all()));

-- ---------------------------------------------------------------------------
-- Master data: all active users read; admin writes; staff may add some lists.
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['clients', 'places', 'job_types', 'cargo_types', 'statuses',
                           'trailers', 'drivers', 'trucks']
  loop
    execute format('create policy %I on public.%I for select to authenticated
                    using ((select app.is_active_user()))', t || '_read', t);
    execute format('create policy %I on public.%I for all to authenticated
                    using ((select app.is_admin())) with check ((select app.is_admin()))', t || '_admin', t);
  end loop;
  -- staff can add new values while entering work (marked added_by_staff by trigger)
  foreach t in array array['clients', 'places', 'cargo_types', 'trailers', 'drivers', 'trucks']
  loop
    execute format('create policy %I on public.%I for insert to authenticated
                    with check ((select app.is_staff()))', t || '_staff_insert', t);
  end loop;
end
$$;

-- ---------------------------------------------------------------------------
-- Allocations
-- ---------------------------------------------------------------------------
create policy allocation_jobs_read on public.allocation_jobs for select to authenticated
  using (app.can_read_date(date));
create policy allocation_jobs_insert on public.allocation_jobs for insert to authenticated
  with check (app.can_write_allocations(base_id, date));
create policy allocation_jobs_update on public.allocation_jobs for update to authenticated
  using (app.can_write_allocations(base_id, date))
  with check (app.can_write_allocations(base_id, date));
create policy allocation_jobs_delete on public.allocation_jobs for delete to authenticated
  using (app.is_admin() or (app.can_write_allocations(base_id, date) and created_by = (select auth.uid())));

create policy allocation_trucks_read on public.allocation_trucks for select to authenticated
  using (app.can_read_date(date));
create policy allocation_trucks_insert on public.allocation_trucks for insert to authenticated
  with check (app.can_write_allocations(base_id, date));
create policy allocation_trucks_update on public.allocation_trucks for update to authenticated
  using (app.can_write_allocations(base_id, date))
  with check (app.can_write_allocations(base_id, date));
create policy allocation_trucks_delete on public.allocation_trucks for delete to authenticated
  using (app.is_admin() or (app.can_write_allocations(base_id, date) and created_by = (select auth.uid())));

-- ---------------------------------------------------------------------------
-- Shift reports
-- ---------------------------------------------------------------------------
create policy shift_reports_read on public.shift_reports for select to authenticated
  using (app.can_read_date(date));
create policy shift_reports_insert on public.shift_reports for insert to authenticated
  with check (app.can_write_shift(base_id, date));
create policy shift_reports_update on public.shift_reports for update to authenticated
  using (app.can_write_shift(base_id, date))
  with check (app.can_write_shift(base_id, date));
create policy shift_reports_delete on public.shift_reports for delete to authenticated
  using (app.is_admin());

create policy trip_lines_read on public.trip_lines for select to authenticated
  using (app.can_read_date(date));
create policy trip_lines_insert on public.trip_lines for insert to authenticated
  with check (app.can_write_shift(base_id, date));
create policy trip_lines_update on public.trip_lines for update to authenticated
  using (app.can_write_shift(base_id, date))
  with check (app.can_write_shift(base_id, date));
create policy trip_lines_delete on public.trip_lines for delete to authenticated
  using (app.is_admin() or (app.can_write_shift(base_id, date) and created_by = (select auth.uid())));

-- ---------------------------------------------------------------------------
-- Generated reports
-- ---------------------------------------------------------------------------
create policy reports_read on public.reports for select to authenticated
  using (app.can_read_date(date));
create policy reports_insert on public.reports for insert to authenticated
  with check (app.is_admin() or (app.is_staff() and base_id = app.my_base() and app.staff_can_write_date(date)));
create policy reports_admin on public.reports for all to authenticated
  using ((select app.is_admin())) with check ((select app.is_admin()));
