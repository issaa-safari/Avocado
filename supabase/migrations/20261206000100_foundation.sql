-- Foundation: private helper schema, bases, roles, user profiles, shared triggers.
-- Time zone for all business dates is Africa/Nairobi.

create schema if not exists app;
comment on schema app is 'Private helper functions used by RLS policies and triggers. Not exposed through the API.';

grant usage on schema app to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Bases (Mombasa, Nairobi, Naivasha). A table rather than an enum so a new
-- base can be added with an insert.
-- ---------------------------------------------------------------------------
create table public.bases (
  id         text primary key check (id ~ '^[a-z][a-z0-9_]*$'),
  name       text not null unique,
  active     boolean not null default true,
  sort_order int not null default 0
);
comment on table public.bases is 'Operating bases. Every staff user and every allocation/shift report belongs to one.';

-- ---------------------------------------------------------------------------
-- Roles and profiles. A profile is created by an admin (service role) next to
-- the Supabase auth user. A login without a profile, or with active = false,
-- has no access to anything.
-- ---------------------------------------------------------------------------
create type public.app_role as enum ('admin', 'manager', 'dispatcher', 'clerk');

create table public.profiles (
  id         uuid primary key references auth.users (id) on delete cascade,
  full_name  text not null check (length(trim(full_name)) > 0),
  phone      text unique check (phone ~ '^[0-9]{10,15}$'),   -- e.g. 254712345678
  email      text,
  role       public.app_role not null,
  base_id    text references public.bases (id),
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- dispatchers and clerks always work for one base
  constraint staff_have_base check (role in ('admin', 'manager') or base_id is not null)
);
comment on column public.profiles.phone is 'Normalised Kenyan/E.164 digits without +, e.g. 254712345678. Used to log in.';

-- ---------------------------------------------------------------------------
-- Helper functions (SECURITY DEFINER so policies can read profiles without
-- recursing through profiles RLS). search_path is pinned to '' for safety.
-- ---------------------------------------------------------------------------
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

-- admin or manager: may read all history
create or replace function app.can_read_all() returns boolean
language sql stable security definer set search_path = ''
as $$ select coalesce(app.my_role() in ('admin', 'manager'), false) $$;

create or replace function app.is_staff() returns boolean
language sql stable security definer set search_path = ''
as $$ select coalesce(app.my_role() in ('dispatcher', 'clerk'), false) $$;

-- Any active user with a profile
create or replace function app.is_active_user() returns boolean
language sql stable security definer set search_path = ''
as $$ select app.my_role() is not null $$;

-- Today's business date in Nairobi.
create or replace function app.today() returns date
language sql stable set search_path = ''
as $$ select (now() at time zone 'Africa/Nairobi')::date $$;

-- Staff may only read today and yesterday (and anything planned ahead).
create or replace function app.staff_can_read_date(d date) returns boolean
language sql stable set search_path = ''
as $$ select d >= app.today() - 1 $$;

-- Staff may write yesterday (late night-shift reports, corrections), today,
-- and tomorrow (planning ahead).
create or replace function app.staff_can_write_date(d date) returns boolean
language sql stable set search_path = ''
as $$ select d between app.today() - 1 and app.today() + 1 $$;

grant execute on all functions in schema app to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Normalisation helpers (immutable so they can be used in indexes).
-- ---------------------------------------------------------------------------
-- "kdx 566 s" -> "KDX566S"
create or replace function app.normalize_plate(p text) returns text
language sql immutable parallel safe set search_path = ''
as $$ select nullif(upper(regexp_replace(coalesce(p, ''), '[^A-Za-z0-9]', '', 'g')), '') $$;

-- DN / gate pass / container numbers: upper case, no spaces or punctuation.
create or replace function app.normalize_ref(r text) returns text
language sql immutable parallel safe set search_path = ''
as $$ select nullif(upper(regexp_replace(coalesce(r, ''), '[^A-Za-z0-9]', '', 'g')), '') $$;

-- Collapse whitespace and upper-case master-data names ("  msc  " -> "MSC").
create or replace function app.normalize_name(n text) returns text
language sql immutable parallel safe set search_path = ''
as $$ select nullif(upper(regexp_replace(trim(coalesce(n, '')), '\s+', ' ', 'g')), '') $$;

-- ---------------------------------------------------------------------------
-- Shared triggers
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- Audit log: every insert/update/delete on business tables.
-- ---------------------------------------------------------------------------
create table public.audit_log (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  user_id    uuid,                         -- auth.uid(); null for service role / scripts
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
  -- skip no-op updates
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
