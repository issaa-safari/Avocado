-- 20261206160439 foundation
-- Foundation: private helper schema, bases, roles, user profiles, shared triggers.
-- Time zone for all business dates is Africa/Nairobi.

create schema if not exists app;
comment on schema app is 'Private helper functions used by RLS policies and triggers. Not exposed through the API.';

grant usage on schema app to authenticated, service_role;

create table public.bases (
  id         text primary key check (id ~ '^[a-z][a-z0-9_]*$'),
  name       text not null unique,
  active     boolean not null default true,
  sort_order int not null default 0
);
comment on table public.bases is 'Operating bases. Every staff user and every allocation/shift report belongs to one.';

create type public.app_role as enum ('admin', 'manager', 'dispatcher', 'clerk');

create table public.profiles (
  id         uuid primary key references auth.users (id) on delete cascade,
  full_name  text not null check (length(trim(full_name)) > 0),
  phone      text unique check (phone ~ '^[0-9]{10,15}$'),
  email      text,
  role       public.app_role not null,
  base_id    text references public.bases (id),
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint staff_have_base check (role in ('admin', 'manager') or base_id is not null)
);
comment on column public.profiles.phone is 'Normalised Kenyan/E.164 digits without +, e.g. 254712345678. Used to log in.';

create or replace function app.my_role() returns public.app_role
language sql stable security definer set search_path = ''
as $$
  select p.role from public.profiles p where p.id = auth.uid() and p.active
$$;

create or replace function app.my_base() returns text
language sql stable security definer set search_path = ''
as $$
  select p.base_id from public.profiles p where p.id = auth.uid() and p.active
$$;

create or replace function app.is_admin() returns boolean
language sql stable security definer set search_path = ''
as $$ select coalesce(app.my_role() = 'admin', false) $$;

create or replace function app.can_read_all() returns boolean
language sql stable security definer set search_path = ''
as $$ select coalesce(app.my_role() in ('admin', 'manager'), false) $$;

create or replace function app.is_staff() returns boolean
language sql stable security definer set search_path = ''
as $$ select coalesce(app.my_role() in ('dispatcher', 'clerk'), false) $$;

create or replace function app.is_active_user() returns boolean
language sql stable security definer set search_path = ''
as $$ select app.my_role() is not null $$;

create or replace function app.today() returns date
language sql stable set search_path = ''
as $$ select (now() at time zone 'Africa/Nairobi')::date $$;

create or replace function app.staff_can_read_date(d date) returns boolean
language sql stable set search_path = ''
as $$ select d >= app.today() - 1 $$;

create or replace function app.staff_can_write_date(d date) returns boolean
language sql stable set search_path = ''
as $$ select d between app.today() - 1 and app.today() + 1 $$;

grant execute on all functions in schema app to authenticated, service_role;

create or replace function app.normalize_plate(p text) returns text
language sql immutable parallel safe set search_path = ''
as $$ select nullif(upper(regexp_replace(coalesce(p, ''), '[^A-Za-z0-9]', '', 'g')), '') $$;

create or replace function app.normalize_ref(r text) returns text
language sql immutable parallel safe set search_path = ''
as $$ select nullif(upper(regexp_replace(coalesce(r, ''), '[^A-Za-z0-9]', '', 'g')), '') $$;

create or replace function app.normalize_name(n text) returns text
language sql immutable parallel safe set search_path = ''
as $$ select nullif(upper(regexp_replace(trim(coalesce(n, '')), '\s+', ' ', 'g')), '') $$;

create or replace function app.set_updated_at() returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end
$$;

create trigger profiles_updated_at before update on public.profiles
  for each row execute function app.set_updated_at();

create table public.audit_log (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  user_id    uuid,
  db_role    text not null default current_user,
  table_name text not null,
  row_id     text,
  action     text not null check (action in ('INSERT', 'UPDATE', 'DELETE')),
  old_data   jsonb,
  new_data   jsonb
);
create index audit_log_table_row_idx on public.audit_log (table_name, row_id);
create index audit_log_at_idx on public.audit_log (at desc);
create index audit_log_user_idx on public.audit_log (user_id, at desc);

create or replace function app.audit() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_old jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end;
  v_new jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end;
begin
  if tg_op = 'UPDATE' and v_old = v_new then
    return new;
  end if;
  insert into public.audit_log (user_id, table_name, row_id, action, old_data, new_data)
  values (auth.uid(), tg_table_name, coalesce(v_new ->> 'id', v_old ->> 'id'), tg_op, v_old, v_new);
  return coalesce(new, old);
end
$$;

create trigger audit after insert or update or delete on public.profiles
  for each row execute function app.audit();
create trigger audit after insert or update or delete on public.bases
  for each row execute function app.audit();
-- 20261206160504 master_data
create or replace function app.master_before_insert() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is not null then
    new.created_by := auth.uid();
    if not app.is_admin() then
      new.added_by_staff := true;
    end if;
  end if;
  return new;
end
$$;

create table public.clients (
  id             uuid primary key default gen_random_uuid(),
  name           text not null check (length(trim(name)) > 0),
  active         boolean not null default true,
  added_by_staff boolean not null default false,
  merged_into_id uuid references public.clients (id),
  erp_customer   text,
  created_by     uuid default auth.uid(),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create unique index clients_name_uniq on public.clients (app.normalize_name(name));

create table public.places (
  id             uuid primary key default gen_random_uuid(),
  name           text not null check (length(trim(name)) > 0),
  active         boolean not null default true,
  added_by_staff boolean not null default false,
  merged_into_id uuid references public.places (id),
  created_by     uuid default auth.uid(),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create unique index places_name_uniq on public.places (app.normalize_name(name));

create table public.job_types (
  id             uuid primary key default gen_random_uuid(),
  name           text not null check (length(trim(name)) > 0),
  is_shunting    boolean not null default false,
  sort_order     int not null default 0,
  active         boolean not null default true,
  added_by_staff boolean not null default false,
  merged_into_id uuid references public.job_types (id),
  created_by     uuid default auth.uid(),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create unique index job_types_name_uniq on public.job_types (app.normalize_name(name));

create table public.cargo_types (
  id                uuid primary key default gen_random_uuid(),
  name              text not null check (length(trim(name)) > 0),
  default_unit_type text check (default_unit_type in ('containers', 'coils', 'bags')),
  sort_order        int not null default 0,
  active            boolean not null default true,
  added_by_staff    boolean not null default false,
  merged_into_id    uuid references public.cargo_types (id),
  created_by        uuid default auth.uid(),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create unique index cargo_types_name_uniq on public.cargo_types (app.normalize_name(name));

create table public.statuses (
  id             uuid primary key default gen_random_uuid(),
  name           text not null check (length(trim(name)) > 0),
  system_only    boolean not null default false,
  is_final       boolean not null default false,
  sort_order     int not null default 0,
  active         boolean not null default true,
  added_by_staff boolean not null default false,
  merged_into_id uuid references public.statuses (id),
  created_by     uuid default auth.uid(),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create unique index statuses_name_uniq on public.statuses (app.normalize_name(name));

create table public.trailers (
  id             uuid primary key default gen_random_uuid(),
  plate          text not null unique check (plate ~ '^[A-Z0-9]{3,12}$'),
  type           text,
  active         boolean not null default true,
  added_by_staff boolean not null default false,
  merged_into_id uuid references public.trailers (id),
  created_by     uuid default auth.uid(),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create table public.drivers (
  id              uuid primary key default gen_random_uuid(),
  full_name       text not null check (length(trim(full_name)) > 0),
  phone           text,
  licence_no      text,
  base_id         text references public.bases (id),
  active          boolean not null default true,
  added_by_staff  boolean not null default false,
  merged_into_id  uuid references public.drivers (id),
  first_name_only boolean generated always as (position(' ' in trim(full_name)) = 0) stored,
  created_by      uuid default auth.uid(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index drivers_name_idx on public.drivers (app.normalize_name(full_name));

create table public.trucks (
  id               uuid primary key default gen_random_uuid(),
  plate            text not null unique check (plate ~ '^[A-Z0-9]{3,12}$'),
  base_id          text references public.bases (id),
  type             text not null default 'other' check (type in ('flatbed', 'coil_carrier', 'other')),
  ownership        text not null default 'own' check (ownership in ('own', 'hired')),
  tracker          text default 'Safetrac',
  usual_driver_id  uuid references public.drivers (id) on delete set null,
  usual_trailer_id uuid references public.trailers (id) on delete set null,
  active           boolean not null default true,
  added_by_staff   boolean not null default false,
  merged_into_id   uuid references public.trucks (id),
  wialon_unit_id   text,
  erp_vehicle      text,
  created_by       uuid default auth.uid(),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create or replace function app.normalize_plate_column() returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.plate := app.normalize_plate(new.plate);
  return new;
end
$$;

create trigger trucks_plate before insert or update of plate on public.trucks
  for each row execute function app.normalize_plate_column();
create trigger trailers_plate before insert or update of plate on public.trailers
  for each row execute function app.normalize_plate_column();

do $$
declare t text;
begin
  foreach t in array array['clients', 'places', 'job_types', 'cargo_types', 'statuses',
                           'trailers', 'drivers', 'trucks']
  loop
    execute format('create trigger master_before_insert before insert on public.%I
                    for each row execute function app.master_before_insert()', t);
    execute format('create trigger set_updated_at before update on public.%I
                    for each row execute function app.set_updated_at()', t);
    execute format('create trigger audit after insert or update or delete on public.%I
                    for each row execute function app.audit()', t);
  end loop;
end
$$;
-- 20261206160531 daily_work
create table public.allocation_jobs (
  id            uuid primary key default gen_random_uuid(),
  date          date not null,
  base_id       text not null references public.bases (id),
  job_type_id   uuid references public.job_types (id),
  client_id     uuid references public.clients (id),
  vessel        text,
  cargo_type_id uuid references public.cargo_types (id),
  from_place_id uuid references public.places (id),
  to_place_id   uuid references public.places (id),
  status_id     uuid references public.statuses (id),
  note          text,
  erp_synced_at timestamptz,
  created_by    uuid default auth.uid(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index allocation_jobs_date_base_idx on public.allocation_jobs (date, base_id);
create index allocation_jobs_client_date_idx on public.allocation_jobs (client_id, date);

create table public.allocation_trucks (
  id              uuid primary key default gen_random_uuid(),
  job_id          uuid not null references public.allocation_jobs (id) on delete cascade,
  date            date not null,
  base_id         text not null references public.bases (id),
  truck_id        uuid not null references public.trucks (id),
  trailer_id      uuid references public.trailers (id),
  driver_id       uuid references public.drivers (id),
  remarks         text,
  status          text not null default 'active' check (status in ('active', 'replaced')),
  replaced_at     timestamptz,
  replaced_by     uuid,
  replaced_by_row uuid references public.allocation_trucks (id),
  created_by      uuid default auth.uid(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint replaced_has_timestamp check (status = 'active' or replaced_at is not null)
);
create index allocation_trucks_date_truck_idx on public.allocation_trucks (date, truck_id);
create index allocation_trucks_truck_date_idx on public.allocation_trucks (truck_id, date);
create index allocation_trucks_job_idx on public.allocation_trucks (job_id);

create unique index allocation_trucks_one_active_truck_per_day
  on public.allocation_trucks (truck_id, date) where status = 'active';
create unique index allocation_trucks_one_active_driver_per_day
  on public.allocation_trucks (driver_id, date) where status = 'active' and driver_id is not null;
create unique index allocation_trucks_one_active_trailer_per_day
  on public.allocation_trucks (trailer_id, date) where status = 'active' and trailer_id is not null;

create or replace function app.allocation_truck_copy_job() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  select j.date, j.base_id into new.date, new.base_id
  from public.allocation_jobs j where j.id = new.job_id;
  return new;
end
$$;

create trigger allocation_trucks_copy_job
  before insert or update of job_id, date, base_id on public.allocation_trucks
  for each row execute function app.allocation_truck_copy_job();

create or replace function app.allocation_job_cascade() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.allocation_trucks t
     set date = new.date, base_id = new.base_id
   where t.job_id = new.id;
  return new;
end
$$;

create trigger allocation_jobs_cascade
  after update of date, base_id on public.allocation_jobs
  for each row when (old.date is distinct from new.date or old.base_id is distinct from new.base_id)
  execute function app.allocation_job_cascade();

create table public.shift_reports (
  id         uuid primary key default gen_random_uuid(),
  date       date not null,
  shift      text not null check (shift in ('1st', '2nd', '3rd', 'Day', 'Night')),
  base_id    text not null references public.bases (id),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (date, shift, base_id)
);
create index shift_reports_date_base_idx on public.shift_reports (date, base_id);

create table public.trip_lines (
  id                  uuid primary key default gen_random_uuid(),
  shift_report_id     uuid not null references public.shift_reports (id) on delete cascade,
  date                date not null,
  base_id             text not null references public.bases (id),
  shift               text not null,
  truck_id            uuid not null references public.trucks (id),
  allocation_truck_id uuid references public.allocation_trucks (id),
  trips               int not null default 0 check (trips >= 0),
  units               numeric(10, 2) check (units >= 0),
  unit_type           text check (unit_type in ('containers', 'coils', 'bags')),
  container_no        text,
  dn_or_gate_pass     text,
  weight_t            numeric(10, 3) check (weight_t >= 0),
  remarks             text,
  erp_synced_at       timestamptz,
  created_by          uuid default auth.uid(),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index trip_lines_date_truck_idx on public.trip_lines (date, truck_id);
create index trip_lines_truck_date_idx on public.trip_lines (truck_id, date);
create index trip_lines_report_idx on public.trip_lines (shift_report_id);
create index trip_lines_alloc_idx on public.trip_lines (allocation_truck_id);
create index trip_lines_container_idx on public.trip_lines (container_no, date) where container_no is not null;

create unique index trip_lines_dn_unique on public.trip_lines (dn_or_gate_pass)
  where dn_or_gate_pass is not null;

create or replace function app.trip_line_before_write() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  select r.date, r.base_id, r.shift into new.date, new.base_id, new.shift
  from public.shift_reports r where r.id = new.shift_report_id;
  new.dn_or_gate_pass := app.normalize_ref(new.dn_or_gate_pass);
  new.container_no := app.normalize_ref(new.container_no);
  return new;
end
$$;

create trigger trip_lines_before_write
  before insert or update on public.trip_lines
  for each row execute function app.trip_line_before_write();

create or replace function app.shift_report_cascade() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.trip_lines l
     set date = new.date, base_id = new.base_id, shift = new.shift
   where l.shift_report_id = new.id;
  return new;
end
$$;

create trigger shift_reports_cascade
  after update of date, base_id, shift on public.shift_reports
  for each row execute function app.shift_report_cascade();

create table public.reports (
  id         uuid primary key default gen_random_uuid(),
  kind       text not null check (kind in ('allocation', 'shift')),
  date       date not null,
  shift      text check (shift in ('1st', '2nd', '3rd', 'Day', 'Night')),
  base_id    text references public.bases (id),
  pdf_path   text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index reports_date_kind_idx on public.reports (date, kind);

create or replace function app.stamp_created_by() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is not null then
    new.created_by := auth.uid();
  end if;
  return new;
end
$$;

do $$
declare t text;
begin
  foreach t in array array['allocation_jobs', 'allocation_trucks', 'shift_reports', 'trip_lines', 'reports']
  loop
    execute format('create trigger stamp_created_by before insert on public.%I
                    for each row execute function app.stamp_created_by()', t);
  end loop;
  foreach t in array array['allocation_jobs', 'allocation_trucks', 'shift_reports', 'trip_lines']
  loop
    execute format('create trigger set_updated_at before update on public.%I
                    for each row execute function app.set_updated_at()', t);
  end loop;
  foreach t in array array['allocation_jobs', 'allocation_trucks', 'shift_reports', 'trip_lines', 'reports']
  loop
    execute format('create trigger audit after insert or update or delete on public.%I
                    for each row execute function app.audit()', t);
  end loop;
end
$$;
-- 20261206160555 rls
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

create or replace function app.can_read_date(p_date date) returns boolean
language sql stable security definer set search_path = ''
as $$
  select app.can_read_all() or (app.is_staff() and app.staff_can_read_date(p_date))
$$;

grant execute on all functions in schema app to authenticated, service_role;

revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
revoke all on all functions in schema public from anon;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
revoke insert, update, delete, truncate on public.audit_log from authenticated;

alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;
alter default privileges in schema public revoke all on functions from anon;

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

create policy bases_read on public.bases for select to authenticated
  using ((select app.is_active_user()));
create policy bases_admin on public.bases for all to authenticated
  using ((select app.is_admin())) with check ((select app.is_admin()));

create policy profiles_read_own on public.profiles for select to authenticated
  using (id = (select auth.uid()));
create policy profiles_read_all on public.profiles for select to authenticated
  using ((select app.can_read_all()));
create policy profiles_admin_write on public.profiles for all to authenticated
  using ((select app.is_admin())) with check ((select app.is_admin()));

create policy audit_read on public.audit_log for select to authenticated
  using ((select app.can_read_all()));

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
  foreach t in array array['clients', 'places', 'cargo_types', 'trailers', 'drivers', 'trucks']
  loop
    execute format('create policy %I on public.%I for insert to authenticated
                    with check ((select app.is_staff()))', t || '_staff_insert', t);
  end loop;
end
$$;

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

create policy reports_read on public.reports for select to authenticated
  using (app.can_read_date(date));
create policy reports_insert on public.reports for insert to authenticated
  with check (app.is_admin() or (app.is_staff() and base_id = app.my_base() and app.staff_can_write_date(date)));
create policy reports_admin on public.reports for all to authenticated
  using ((select app.is_admin())) with check ((select app.is_admin()));
-- 20261206164915 save_allocations
create or replace function app.alloc_label(p_row uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select concat(coalesce(c.name, jt.name, 'another job'),
                case when tp.name is not null then ' → ' || tp.name end,
                ' (' || b.name || ')')
  from public.allocation_trucks t
  join public.allocation_jobs j on j.id = t.job_id
  join public.bases b on b.id = t.base_id
  left join public.clients c on c.id = j.client_id
  left join public.job_types jt on jt.id = j.job_type_id
  left join public.places tp on tp.id = j.to_place_id
  where t.id = p_row
$$;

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

  drop table if exists pg_temp._jobs, pg_temp._rows, pg_temp._out;

  create temp table _jobs on commit drop as
  select (j.ord - 1)::int                                  as ji,
         nullif(j.v ->> 'id', '')::uuid                    as id,
         coalesce((j.v ->> 'removed')::boolean, false)     as removed,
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
         'new'::text                                       as kind,
         null::uuid                                        as new_id
  from pg_temp._jobs j
  cross join lateral jsonb_array_elements(j.trucks) with ordinality t(v, ord)
  where not j.removed;

  create temp table _out (id uuid primary key, truck_id uuid) on commit drop;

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

  update pg_temp._rows x
     set kind = case when a.truck_id = x.truck_id then 'kept' else 'swap' end
    from public.allocation_trucks a
   where a.id = x.id;

  insert into pg_temp._out (id, truck_id)
  select a.id, a.truck_id
  from public.allocation_trucks a
  join pg_temp._jobs j on j.id = a.job_id
  where a.status = 'active'
    and (j.removed
         or not exists (select 1 from pg_temp._rows x where x.id = a.id and x.kind = 'kept'))
  on conflict do nothing;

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

  begin
    update public.allocation_trucks a
       set status = 'replaced', replaced_at = now(), replaced_by = v_uid
     where a.id in (select o.id from pg_temp._out o);
    get diagnostics v_replaced = row_count;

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
      update public.allocation_trucks a set replaced_by_row = v_new_id
       where a.id in (select o.id from pg_temp._out o where o.truck_id = r.truck_id)
          or a.id = r.old_id;
    end loop;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'code', 'conflict',
      'message', 'Someone else changed the allocation at the same time. Reload the page and try again.')));
  end;

  select array_agg(j.id order by j.ji) into v_job_ids from pg_temp._jobs j;
  return jsonb_build_object('ok', true, 'job_ids', to_jsonb(v_job_ids), 'replaced', v_replaced);
end
$$;

revoke all on function public.save_allocations(jsonb) from public, anon;
grant execute on function public.save_allocations(jsonb) to authenticated;
revoke all on function app.alloc_label(uuid) from public;
grant execute on function app.alloc_label(uuid) to authenticated;
-- 20261206171053 save_trip_lines
create or replace function app.night_shift_started(p_date date, p_now timestamptz) returns boolean
language sql immutable set search_path = ''
as $$
  select (p_now at time zone 'Africa/Nairobi') >= (p_date + time '12:00')
$$;

create or replace function app.loads_for_bags(p_bags numeric) returns int
language sql immutable set search_path = ''
as $$
  select case when coalesce(p_bags, 0) <= 0 then 0 else greatest(1, round(p_bags / 600.0))::int end
$$;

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
  if v_shift = 'Night' and not app.night_shift_started(v_date, now()) then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'field', 'date', 'code', 'night_shift_date',
      'message', 'Tonight''s night shift hasn''t started yet. A night shift report posted in the morning belongs to '
                 || to_char(v_date - 1, 'DD/MM/YYYY') || '.')));
  end if;

  select k.plate into v_plate from public.trucks k where k.id = v_truck;
  if v_plate is null then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'field', 'truck', 'code', 'required', 'message', 'Choose a truck.')));
  end if;

  select a.id, j.client_id into v_alloc, v_client
  from public.allocation_trucks a join public.allocation_jobs j on j.id = a.job_id
  where a.truck_id = v_truck and a.date = v_date and a.base_id = v_base and a.status = 'active'
  limit 1;

  select coalesce(array_agg(app.normalize_ref(x)), '{}') into v_confirm
  from jsonb_array_elements_text(coalesce(p -> 'confirm_containers', '[]'::jsonb)) x;

  select r2.id into v_report from public.shift_reports r2
  where r2.date = v_date and r2.shift = v_shift and r2.base_id = v_base;

  drop table if exists pg_temp._lines, pg_temp._mine;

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
         null::int                                          as trips
  from jsonb_array_elements(coalesce(p -> 'lines', '[]'::jsonb)) with ordinality l(v, ord);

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
  where true;
  for r in select * from pg_temp._lines x where x.unit_type = 'containers' and x.units <> trunc(x.units) loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'units', 'code', 'invalid',
      'message', 'Containers must be a whole number.');
  end loop;
  for r in select * from pg_temp._lines x where x.unit_type = 'bags' and x.trips > 0 and coalesce(x.units, 0) = 0 loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'units', 'code', 'required',
      'message', 'Enter the number of bags.');
  end loop;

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

    update public.trip_lines t set dn_or_gate_pass = null
      from pg_temp._lines x
     where x.id = t.id and t.dn_or_gate_pass is distinct from x.dn;

    update public.trip_lines t
       set trips = x.trips, units = x.units, unit_type = x.unit_type, container_no = x.container_no,
           dn_or_gate_pass = x.dn, weight_t = x.weight_t, remarks = x.remarks,
           allocation_truck_id = v_alloc
      from pg_temp._lines x
     where x.id = t.id;

    v_ids := '{}';
    for r in select * from pg_temp._lines x order by x.li loop
      if r.id is null then
        insert into public.trip_lines (shift_report_id, truck_id, allocation_truck_id, trips, units, unit_type,
                                       container_no, dn_or_gate_pass, weight_t, remarks, created_at)
        values (v_report, v_truck, v_alloc, r.trips, r.units, r.unit_type,
                r.container_no, r.dn, r.weight_t, r.remarks, clock_timestamp())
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

revoke all on function public.save_trip_lines(jsonb) from public, anon;
grant execute on function public.save_trip_lines(jsonb) to authenticated;
grant execute on function app.night_shift_started(date, timestamptz) to authenticated;
grant execute on function app.loads_for_bags(numeric) to authenticated;
-- 20261206172754 reports
drop policy if exists reports_insert on public.reports;
create policy reports_insert on public.reports for insert to authenticated
  with check (
    app.is_admin()
    or (app.my_role() = 'manager' and app.is_active_user())
    or (app.is_staff() and base_id = app.my_base() and app.staff_can_read_date(date) and date <= app.today() + 1)
  );

create index if not exists reports_created_idx on public.reports (created_at desc);

create or replace function app.report_link_valid(p_created timestamptz) returns boolean
language sql stable set search_path = ''
as $$ select p_created > now() - interval '7 days' $$;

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
-- 20261206184220 third_shift
do $mig$
declare d text;
begin
  d := pg_get_functiondef('public.save_trip_lines(jsonb)'::regprocedure);
  d := replace(d,
$o$  if v_shift = 'Night' and not app.night_shift_started(v_date, now()) then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'field', 'date', 'code', 'night_shift_date',
      'message', 'Tonight''s night shift hasn''t started yet. A night shift report posted in the morning belongs to '
                 || to_char(v_date - 1, 'DD/MM/YYYY') || '.')));$o$,
$n$  -- Rule 7: Night and 3rd shift (23:00 - 05:30) run past midnight
  if v_shift in ('Night', '3rd') and not app.night_shift_started(v_date, now()) then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'field', 'date', 'code', 'night_shift_date',
      'message', 'Tonight''s ' || v_shift || ' shift hasn''t started yet. A ' || v_shift
                 || ' shift report posted in the morning belongs to ' || to_char(v_date - 1, 'DD/MM/YYYY') || '.')));$n$);
  if position('''3rd''' in d) = 0 then
    raise exception 'third_shift patch did not apply';
  end if;
  execute d;
end
$mig$;
-- 20261206185700 dashboard
-- Phase 5: dashboard, trends and the master data merge.
-- Admins and managers only (staff see today / yesterday on their own screens).

create or replace function app.require_read_all() returns void
language plpgsql stable set search_path = ''
as $$
begin
  if not app.can_read_all() then
    raise exception 'Only admins and managers can see the dashboard.' using errcode = '42501';
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- Fleet status for one day: every truck, its allocation (any base), trips and flags.
--   no_shift_report      allocated to a shunting job, no shift report line that day
--   allocated_zero_trips allocated, reported, but 0 trips (NIL)
--   trips_not_allocated  trips reported but no active allocation that day
--   idle                 no allocation and no trips for 2+ days (today included)
-- p_base filters on the truck's base or the base it was allocated to.
-- ---------------------------------------------------------------------------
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
    select a.truck_id, a.base_id, a.job_id, a.driver_id, a.trailer_id
    from public.allocation_trucks a
    join public.allocation_jobs j on j.id = a.job_id
    left join public.statuses s on s.id = j.status_id
    where a.date = p_date and a.status = 'active' and coalesce(s.name, '') <> 'Cancelled'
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

-- ---------------------------------------------------------------------------
-- Trends between two dates (at most 92 days): per day, per truck, per client.
-- ---------------------------------------------------------------------------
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
    select a.date, a.truck_id, a.status from public.allocation_trucks a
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
           (select count(*) from alloc a where a.date = d.d and a.status = 'replaced')::int replaced,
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

-- ---------------------------------------------------------------------------
-- Merge a duplicate master-data value into the right one (admin only), e.g.
-- driver "Charles Lenjo" -> "Charles Lejo". Every reference moves to the kept
-- value; the duplicate is kept (inactive, merged_into_id set) so history and
-- the audit log still make sense.
-- ---------------------------------------------------------------------------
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
  if not app.is_admin() then
    return jsonb_build_object('ok', false, 'error', 'Only admins can merge.');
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

revoke all on function public.fleet_status(date, text) from public, anon;
revoke all on function public.dashboard_trends(date, date, text) from public, anon;
revoke all on function public.merge_master(text, uuid, uuid) from public, anon;
grant execute on function public.fleet_status(date, text) to authenticated;
grant execute on function public.dashboard_trends(date, date, text) to authenticated;
grant execute on function public.merge_master(text, uuid, uuid) to authenticated;

-- history search: DN / container / remarks
create index if not exists trip_lines_date_idx on public.trip_lines (date);
create index if not exists allocation_trucks_date_idx on public.allocation_trucks (date);

-- ---------------------------------------------------------------------------
-- History search and export: one row per trip line / per allocated truck, with
-- names instead of ids. security_invoker, so each user's RLS applies as usual.
-- ---------------------------------------------------------------------------
create or replace view public.history_trips with (security_invoker = true) as
select t.id, t.date, t.shift, t.base_id, b.name as base,
       t.truck_id, k.plate as truck, d.id as driver_id, d.full_name as driver, r.plate as trailer,
       c.id as client_id, c.name as client, j.vessel, fp.name as from_place, tp.name as to_place,
       t.trips, t.units, t.unit_type, t.container_no, t.dn_or_gate_pass, t.weight_t, t.remarks,
       (t.allocation_truck_id is not null) as on_allocation,
       p.full_name as entered_by, t.created_at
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

create or replace view public.history_allocations with (security_invoker = true) as
select a.id, a.date, a.base_id, b.name as base,
       a.truck_id, k.plate as truck, d.id as driver_id, d.full_name as driver, r.plate as trailer,
       jt.name as job_type, c.id as client_id, c.name as client, j.vessel, ct.name as cargo,
       fp.name as from_place, tp.name as to_place, s.name as job_status,
       a.status as plan, a.replaced_at, a.remarks, j.note,
       p.full_name as entered_by, a.created_at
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

revoke all on public.history_trips, public.history_allocations from public, anon;
grant select on public.history_trips, public.history_allocations to authenticated;

revoke execute on all functions in schema public from public, anon;
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
