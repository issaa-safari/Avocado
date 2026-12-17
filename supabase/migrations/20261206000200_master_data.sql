-- Master data. Admin edits everything; staff may add new trucks, trailers,
-- drivers, clients, places and cargo types while entering work. Those rows are
-- marked added_by_staff = true for admin review. Job types and statuses are
-- admin-only lists.
--
-- Every master table has:
--   active          - hidden from pickers when false (never deleted once used)
--   added_by_staff  - set automatically when a non-admin inserts
--   merged_into_id  - set when an admin merges a duplicate into another row
--   created_by / created_at / updated_at

-- Force added_by_staff for non-admin inserts and stamp created_by.
create or replace function app.master_before_insert() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is not null then
    new.created_by := auth.uid();          -- clients cannot claim another author
    if not app.is_admin() then
      new.added_by_staff := true;
    end if;
  end if;
  return new;
end
$$;

-- ---------------------------------------------------------------------------
-- Simple named lists
-- ---------------------------------------------------------------------------
create table public.clients (
  id             uuid primary key default gen_random_uuid(),
  name           text not null check (length(trim(name)) > 0),
  active         boolean not null default true,
  added_by_staff boolean not null default false,
  merged_into_id uuid references public.clients (id),
  erp_customer   text,                     -- later: ERPNext Customer name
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
  is_shunting    boolean not null default false,   -- drives the "No shift report" dashboard flag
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
  system_only    boolean not null default false,   -- e.g. Replaced: set by the system, not picked
  is_final       boolean not null default false,   -- Completed / Cancelled
  sort_order     int not null default 0,
  active         boolean not null default true,
  added_by_staff boolean not null default false,
  merged_into_id uuid references public.statuses (id),
  created_by     uuid default auth.uid(),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create unique index statuses_name_uniq on public.statuses (app.normalize_name(name));

-- ---------------------------------------------------------------------------
-- Fleet
-- ---------------------------------------------------------------------------
create table public.trailers (
  id             uuid primary key default gen_random_uuid(),
  plate          text not null unique check (plate ~ '^[A-Z0-9]{3,12}$'),   -- e.g. ZJ3202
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
  -- flagged for admin review: saved with a first name only ("Charles")
  first_name_only boolean generated always as (position(' ' in trim(full_name)) = 0) stored,
  created_by      uuid default auth.uid(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index drivers_name_idx on public.drivers (app.normalize_name(full_name));

create table public.trucks (
  id               uuid primary key default gen_random_uuid(),
  plate            text not null unique check (plate ~ '^[A-Z0-9]{3,12}$'),  -- e.g. KDX566S
  base_id          text references public.bases (id),
  type             text not null default 'other' check (type in ('flatbed', 'coil_carrier', 'other')),
  ownership        text not null default 'own' check (ownership in ('own', 'hired')),
  tracker          text default 'Safetrac',
  usual_driver_id  uuid references public.drivers (id) on delete set null,
  usual_trailer_id uuid references public.trailers (id) on delete set null,
  active           boolean not null default true,
  added_by_staff   boolean not null default false,
  merged_into_id   uuid references public.trucks (id),
  wialon_unit_id   text,     -- later: Safetrac / Wialon GPS unit
  erp_vehicle      text,     -- later: ERPNext Vehicle name
  created_by       uuid default auth.uid(),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- Plate normalisation: "kdx 566 s" -> "KDX566S" before the format check runs.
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

-- created_by / added_by_staff, updated_at, audit on every master table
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
