-- Daily work: allocations (jobs + trucks), shift reports (+ trip lines), generated reports.
--
-- date / base_id (and shift on trip_lines) are copied from the parent row onto
-- the child rows by triggers. That keeps RLS checks cheap and lets the
-- database itself enforce the per-day uniqueness rules with partial indexes.

-- ---------------------------------------------------------------------------
-- Allocations
-- ---------------------------------------------------------------------------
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
  erp_synced_at timestamptz,               -- later: pushed to ERPNext as Delivery Trip
  created_by    uuid default auth.uid(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index allocation_jobs_date_base_idx on public.allocation_jobs (date, base_id);
create index allocation_jobs_client_date_idx on public.allocation_jobs (client_id, date);

create table public.allocation_trucks (
  id              uuid primary key default gen_random_uuid(),
  job_id          uuid not null references public.allocation_jobs (id) on delete cascade,
  date            date not null,           -- copied from job
  base_id         text not null references public.bases (id),  -- copied from job
  truck_id        uuid not null references public.trucks (id),
  trailer_id      uuid references public.trailers (id),
  driver_id       uuid references public.drivers (id),
  remarks         text,
  status          text not null default 'active' check (status in ('active', 'replaced')),
  replaced_at     timestamptz,
  replaced_by     uuid,                    -- user who made the change of plan
  replaced_by_row uuid references public.allocation_trucks (id),
  created_by      uuid default auth.uid(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint replaced_has_timestamp check (status = 'active' or replaced_at is not null)
);
create index allocation_trucks_date_truck_idx on public.allocation_trucks (date, truck_id);
create index allocation_trucks_truck_date_idx on public.allocation_trucks (truck_id, date);
create index allocation_trucks_job_idx on public.allocation_trucks (job_id);

-- Rules 1 & 2: one active allocation per truck per day (across all bases).
create unique index allocation_trucks_one_active_truck_per_day
  on public.allocation_trucks (truck_id, date) where status = 'active';
-- Rule 3: a driver or trailer can't be on two trucks on the same day.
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

-- ---------------------------------------------------------------------------
-- Shift reports
-- ---------------------------------------------------------------------------
create table public.shift_reports (
  id         uuid primary key default gen_random_uuid(),
  date       date not null,      -- business date: a night shift posted next morning keeps the previous day
  shift      text not null check (shift in ('1st', '2nd', '3rd', 'Day', 'Night')),
  base_id    text not null references public.bases (id),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (date, shift, base_id)   -- several clerks add lines to the same report
);
create index shift_reports_date_base_idx on public.shift_reports (date, base_id);

create table public.trip_lines (
  id                  uuid primary key default gen_random_uuid(),
  shift_report_id     uuid not null references public.shift_reports (id) on delete cascade,
  date                date not null,   -- copied from shift report
  base_id             text not null references public.bases (id),
  shift               text not null,
  truck_id            uuid not null references public.trucks (id),
  allocation_truck_id uuid references public.allocation_trucks (id),  -- null = "not on allocation"
  trips               int not null default 0 check (trips >= 0),           -- 0 = NIL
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

-- Rule 4: DN / gate pass numbers are unique forever.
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

-- ---------------------------------------------------------------------------
-- Generated PDF reports (Phase 4 fills these in)
-- ---------------------------------------------------------------------------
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

-- created_by is always the logged-in user (service role / import may set it).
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

-- created_by, updated_at and audit on daily tables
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
