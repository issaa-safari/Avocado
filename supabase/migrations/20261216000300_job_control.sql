-- Job control (16/12/2026). Approved and applied to production 16/12/2026.
--
--  1. Permission job_control: all job-control flags and lists, and the Ethos copies. Not in the
--     Admin preset. Only someone who has it can give it or take it away (checked in the database).
--     Given to Issa (issaali_1st@yahoo.com) only.
--  2. Read-only copies of Ethos (ERPNext): Sales Orders (= Job Files) with items (incl. Ethos's own
--     delivered quantity), Delivery Notes and Delivery Trips. Written only by the ethos-sync Edge Function (service role), read
--     only with job_control. No rates, amounts or totals. Not in the audit log.
--  3. allocation_trucks.job_file: each allocated truck has a Job File (Sales Order number) or none
--     yet ("No job file yet"). Set through set_job_file(), logged in allocation_changes.
--     Dispatchers search open files through job_file_search() (number, customer, consignee, BL only).
--  4. GPS: stops of 30 minutes or more (gps_stops) and trips with km (gps_trips), for the
--     "job started" rule. The 2-hour long-stop report (gps_events) is unchanged.
--  5. ethos-sync schedule (pg_cron), protected like gps-sync.

-- ===========================================================================
-- 1. Permission
-- ===========================================================================
create or replace function app.all_permissions() returns text[]
language sql immutable set search_path = ''
as $$
  select array['allocation.view', 'allocation.edit', 'shift.enter', 'shift.close', 'shift.reopen', 'reports',
               'dashboard', 'history', 'master_data', 'users', 'any_date', 'job_control']
$$;

create or replace function app.role_preset(p_role public.app_role) returns text[]
language sql immutable set search_path = ''
as $$
  select case p_role
    when 'admin' then array_remove(app.all_permissions(), 'job_control')   -- never in a preset
    when 'manager' then array['allocation.view', 'reports', 'dashboard', 'history']
    when 'dispatcher' then array['allocation.view', 'allocation.edit', 'shift.enter', 'shift.close', 'shift.reopen', 'reports']
    when 'clerk' then array['shift.enter', 'shift.close', 'reports']
    else '{}'::text[] end
$$;

-- Giving or taking away job_control needs job_control. (auth.uid() is null only for the database
-- owner and the service role: migrations and server scripts.)
create or replace function app.job_control_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  had boolean := tg_op = 'UPDATE' and 'job_control' = any (coalesce(old.permissions, '{}'));
  has boolean := 'job_control' = any (coalesce(new.permissions, '{}'));
begin
  if had is distinct from has and auth.uid() is not null and not app.has_perm('job_control') then
    raise exception 'Only someone with Job control can give or take away Job control.' using errcode = '42501';
  end if;
  return new;
end
$$;
create trigger zz_job_control_guard before insert or update of permissions on public.profiles
  for each row execute function app.job_control_guard();

update public.profiles p
   set permissions = array_append(p.permissions, 'job_control')
 where lower(p.email) = 'issaali_1st@yahoo.com' and not 'job_control' = any (p.permissions);

-- ===========================================================================
-- 2. Ethos copies (read-only mirror)
-- ===========================================================================
create table public.ethos_sales_orders (
  name                 text primary key,             -- SAL-ORD-2026-00255
  docstatus            int not null,
  status               text,
  customer             text,
  customer_name        text,
  consignee            text,
  job_location         text,
  destination_type     text,
  order_type           text,
  bl_number            text,
  description          text,
  vessel_arrival_date  date,                         -- Ethos labels transaction_date "Vessel Arrival Date"
  expected_start       date,
  expected_end         date,
  delivery_date        date,
  delivery_status      text,
  per_delivered        numeric(6, 2),
  billing_status       text,
  per_billed           numeric(6, 2),
  created_at           timestamptz,
  modified_at          timestamptz,
  synced_at            timestamptz not null default now()
);
create index ethos_sales_orders_status_idx on public.ethos_sales_orders (status);

create table public.ethos_so_items (
  so_name         text not null references public.ethos_sales_orders (name) on delete cascade,
  idx             int not null,
  item_code       text,
  item_name       text,
  qty             numeric(14, 3),
  uom             text,
  delivered_qty   numeric(14, 3),
  returned_qty    numeric(14, 3),
  container_no    text,
  bags            int,
  route           text,
  primary key (so_name, idx)
);

create table public.ethos_delivery_notes (
  name            text primary key,                  -- MAT-DN-2026-08454
  docstatus       int not null,
  status          text,
  so_name         text,                              -- custom_so
  plate           text,                              -- custom_vehicles, normalised
  truck_id        uuid references public.trucks (id),
  trailer         text,
  driver          text,
  driver_name     text,
  customer        text,
  customer_name   text,
  consignee       text,
  posting_date    date,
  posting_time    time,
  slip_refs       text,                              -- custom_delivery_note_refs as typed
  slips           text[] not null default '{}',      -- normalised: digits only, no leading zeros
  bl_number       text,
  is_return       boolean not null default false,
  per_billed      numeric(6, 2),
  created_at      timestamptz,
  modified_at     timestamptz,
  synced_at       timestamptz not null default now()
);
create index ethos_delivery_notes_so_idx on public.ethos_delivery_notes (so_name);
create index ethos_delivery_notes_truck_idx on public.ethos_delivery_notes (truck_id, posting_date);
create index ethos_delivery_notes_slips_idx on public.ethos_delivery_notes using gin (slips);

create table public.ethos_delivery_trips (
  name            text primary key,
  docstatus       int not null,
  status          text,
  so_name         text,
  dn_name         text,
  plate           text,
  truck_id        uuid references public.trucks (id),
  trailer         text,
  driver          text,
  driver_name     text,
  departure_time  timestamptz,
  slip_ref        text,
  slips           text[] not null default '{}',
  bl_number       text,
  created_at      timestamptz,
  modified_at     timestamptz,
  synced_at       timestamptz not null default now()
);
create index ethos_delivery_trips_so_idx on public.ethos_delivery_trips (so_name);
create index ethos_delivery_trips_truck_idx on public.ethos_delivery_trips (truck_id, departure_time);

create table public.ethos_sync_log (
  id      uuid primary key default gen_random_uuid(),
  at      timestamptz not null default now(),
  mode    text not null,
  ok      boolean not null,
  detail  jsonb not null default '{}'
);
create index ethos_sync_log_at_idx on public.ethos_sync_log (at desc);

-- Where each document type's sync got to (Ethos "modified", Nairobi local time as Ethos stores it)
create table public.ethos_sync_state (
  doctype        text primary key,
  last_modified  text,
  updated_at     timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['ethos_sales_orders', 'ethos_so_items', 'ethos_delivery_notes',
                           'ethos_delivery_trips', 'ethos_sync_log', 'ethos_sync_state']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using ((select app.has_perm(''job_control'')))',
                   t || '_read', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end
$$;

-- "04317", "4317_", "04317-" -> "4317"; several in one field are split on anything not a digit.
create or replace function app.slip_numbers(p text) returns text[]
language sql immutable parallel safe set search_path = ''
as $$
  select coalesce(array_agg(distinct ltrim(m[1], '0')) filter (where ltrim(m[1], '0') <> ''), '{}')
    from regexp_matches(coalesce(p, ''), '(\d{3,7})', 'g') m
$$;

-- p: {run:{mode}, orders:[{name,...,items:[...]}], notes:[{...}], trips:[{...}], state:{doctype: last_modified}}
create or replace function public.ethos_ingest(p jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  n_so int := 0; n_dn int := 0; n_dt int := 0;
  o jsonb; d jsonb; s jsonb;
begin
  for o in select * from jsonb_array_elements(coalesce(p -> 'orders', '[]')) loop
    insert into public.ethos_sales_orders as x (name, docstatus, status, customer, customer_name, consignee, job_location,
      destination_type, order_type, bl_number, description, vessel_arrival_date, expected_start, expected_end,
      delivery_date, delivery_status, per_delivered, billing_status, per_billed, created_at, modified_at, synced_at)
    values (o ->> 'name', (o ->> 'docstatus')::int, o ->> 'status', o ->> 'customer', o ->> 'customer_name',
      o ->> 'consignee', o ->> 'job_location', o ->> 'destination_type', o ->> 'order_type', o ->> 'bl_number',
      o ->> 'description', nullif(o ->> 'vessel_arrival_date', '')::date, nullif(o ->> 'expected_start', '')::date,
      nullif(o ->> 'expected_end', '')::date, nullif(o ->> 'delivery_date', '')::date, o ->> 'delivery_status',
      nullif(o ->> 'per_delivered', '')::numeric, o ->> 'billing_status', nullif(o ->> 'per_billed', '')::numeric,
      nullif(o ->> 'created_at', '')::timestamptz, nullif(o ->> 'modified_at', '')::timestamptz, now())
    on conflict (name) do update set docstatus = excluded.docstatus, status = excluded.status,
      customer = excluded.customer, customer_name = excluded.customer_name, consignee = excluded.consignee,
      job_location = excluded.job_location, destination_type = excluded.destination_type,
      order_type = excluded.order_type, bl_number = excluded.bl_number, description = excluded.description,
      vessel_arrival_date = excluded.vessel_arrival_date, expected_start = excluded.expected_start,
      expected_end = excluded.expected_end, delivery_date = excluded.delivery_date,
      delivery_status = excluded.delivery_status, per_delivered = excluded.per_delivered,
      billing_status = excluded.billing_status, per_billed = excluded.per_billed,
      created_at = excluded.created_at, modified_at = excluded.modified_at, synced_at = now();
    if o ? 'items' then
      delete from public.ethos_so_items i where i.so_name = o ->> 'name';
      insert into public.ethos_so_items (so_name, idx, item_code, item_name, qty, uom, delivered_qty, returned_qty,
                                         container_no, bags, route)
      select o ->> 'name', (i ->> 'idx')::int, i ->> 'item_code', i ->> 'item_name', nullif(i ->> 'qty', '')::numeric,
             i ->> 'uom', nullif(i ->> 'delivered_qty', '')::numeric, nullif(i ->> 'returned_qty', '')::numeric,
             i ->> 'container_no', nullif(i ->> 'bags', '')::int, i ->> 'route'
        from jsonb_array_elements(o -> 'items') i
      on conflict do nothing;
    end if;
    n_so := n_so + 1;
  end loop;

  for d in select * from jsonb_array_elements(coalesce(p -> 'notes', '[]')) loop
    insert into public.ethos_delivery_notes as x (name, docstatus, status, so_name, plate, truck_id, trailer, driver,
      driver_name, customer, customer_name, consignee, posting_date, posting_time, slip_refs, slips, bl_number,
      is_return, per_billed, created_at, modified_at, synced_at)
    values (d ->> 'name', (d ->> 'docstatus')::int, d ->> 'status', nullif(d ->> 'so_name', ''),
      app.normalize_plate(d ->> 'plate'),
      (select t.id from public.trucks t where t.plate = app.normalize_plate(d ->> 'plate') and t.merged_into_id is null),
      d ->> 'trailer', d ->> 'driver', d ->> 'driver_name', d ->> 'customer', d ->> 'customer_name', d ->> 'consignee',
      nullif(d ->> 'posting_date', '')::date, nullif(d ->> 'posting_time', '')::time, d ->> 'slip_refs',
      app.slip_numbers(d ->> 'slip_refs'), d ->> 'bl_number', coalesce((d ->> 'is_return')::boolean, false),
      nullif(d ->> 'per_billed', '')::numeric, nullif(d ->> 'created_at', '')::timestamptz,
      nullif(d ->> 'modified_at', '')::timestamptz, now())
    on conflict (name) do update set docstatus = excluded.docstatus, status = excluded.status,
      so_name = excluded.so_name, plate = excluded.plate, truck_id = excluded.truck_id, trailer = excluded.trailer,
      driver = excluded.driver, driver_name = excluded.driver_name, customer = excluded.customer,
      customer_name = excluded.customer_name, consignee = excluded.consignee, posting_date = excluded.posting_date,
      posting_time = excluded.posting_time, slip_refs = excluded.slip_refs, slips = excluded.slips,
      bl_number = excluded.bl_number, is_return = excluded.is_return, per_billed = excluded.per_billed,
      created_at = excluded.created_at, modified_at = excluded.modified_at, synced_at = now();
    n_dn := n_dn + 1;
  end loop;

  for s in select * from jsonb_array_elements(coalesce(p -> 'trips', '[]')) loop
    insert into public.ethos_delivery_trips as x (name, docstatus, status, so_name, dn_name, plate, truck_id, trailer,
      driver, driver_name, departure_time, slip_ref, slips, bl_number, created_at, modified_at, synced_at)
    values (s ->> 'name', (s ->> 'docstatus')::int, s ->> 'status', nullif(s ->> 'so_name', ''), nullif(s ->> 'dn_name', ''),
      app.normalize_plate(s ->> 'plate'),
      (select t.id from public.trucks t where t.plate = app.normalize_plate(s ->> 'plate') and t.merged_into_id is null),
      s ->> 'trailer', s ->> 'driver', s ->> 'driver_name', nullif(s ->> 'departure_time', '')::timestamptz,
      s ->> 'slip_ref', app.slip_numbers(s ->> 'slip_ref'), s ->> 'bl_number',
      nullif(s ->> 'created_at', '')::timestamptz, nullif(s ->> 'modified_at', '')::timestamptz, now())
    on conflict (name) do update set docstatus = excluded.docstatus, status = excluded.status,
      so_name = excluded.so_name, dn_name = excluded.dn_name, plate = excluded.plate, truck_id = excluded.truck_id,
      trailer = excluded.trailer, driver = excluded.driver, driver_name = excluded.driver_name,
      departure_time = excluded.departure_time, slip_ref = excluded.slip_ref, slips = excluded.slips,
      bl_number = excluded.bl_number, created_at = excluded.created_at, modified_at = excluded.modified_at,
      synced_at = now();
    n_dt := n_dt + 1;
  end loop;

  insert into public.ethos_sync_state (doctype, last_modified, updated_at)
  select k, v #>> '{}', now() from jsonb_each(coalesce(p -> 'state', '{}')) as e(k, v)
  on conflict (doctype) do update set last_modified = excluded.last_modified, updated_at = now();

  insert into public.ethos_sync_log (mode, ok, detail)
  values (coalesce(p -> 'run' ->> 'mode', 'manual'), true,
          jsonb_build_object('orders', n_so, 'notes', n_dn, 'trips', n_dt) || coalesce(p -> 'run' -> 'detail', '{}'));
  delete from public.ethos_sync_log where at < now() - interval '30 days';
  return jsonb_build_object('ok', true, 'orders', n_so, 'notes', n_dn, 'trips', n_dt);
end
$$;
revoke all on function public.ethos_ingest(jsonb) from public, anon, authenticated;
grant execute on function public.ethos_ingest(jsonb) to service_role;

create or replace function public.ethos_log_failure(p_mode text, p_error text) returns void
language sql security definer set search_path = ''
as $$ insert into public.ethos_sync_log (mode, ok, detail) values (p_mode, false, jsonb_build_object('error', left(p_error, 500))) $$;
revoke all on function public.ethos_log_failure(text, text) from public, anon, authenticated;
grant execute on function public.ethos_log_failure(text, text) to service_role;

-- A truck matched later (plate added to the fleet after the note was synced)
create or replace function app.ethos_link_truck() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.ethos_delivery_notes n set truck_id = new.id where n.plate = new.plate and n.truck_id is null;
  update public.ethos_delivery_trips n set truck_id = new.id where n.plate = new.plate and n.truck_id is null;
  return new;
end
$$;
create trigger ethos_link_truck after insert or update of plate on public.trucks
  for each row execute function app.ethos_link_truck();

-- ===========================================================================
-- 3. Job File on each allocated truck
-- ===========================================================================
alter table public.allocation_trucks add column job_file text
  check (job_file ~ '^[A-Z]{2,5}-[A-Z]{2,5}-\d{4}-\d{3,6}$');
create index allocation_trucks_job_file_idx on public.allocation_trucks (job_file) where job_file is not null;

alter table public.allocation_changes drop constraint allocation_changes_kind_check;
alter table public.allocation_changes add constraint allocation_changes_kind_check
  check (kind in ('job_added', 'job_cancelled', 'status_changed', 'truck_added', 'truck_removed', 'truck_replaced',
                  'truck_moved', 'driver_changed', 'trailer_changed', 'job_file_changed'));

-- A truck swapped in on the same job takes over the Job File of the truck it replaced.
create or replace function app.allocation_inherit_job_file() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.replaced_by_row is not null and new.job_file is not null then
    update public.allocation_trucks a set job_file = new.job_file
     where a.id = new.replaced_by_row and a.job_file is null and a.job_id = new.job_id;
  end if;
  return new;
end
$$;
create trigger allocation_inherit_job_file after update of replaced_by_row on public.allocation_trucks
  for each row execute function app.allocation_inherit_job_file();

-- Open Job Files for the picker: number, customer, consignee and BL only (no Ethos access needed).
create or replace function public.job_file_search(p_q text) returns table (
  name text, customer_name text, consignee text, bl_number text, job_location text, created date
)
language plpgsql stable security definer set search_path = ''
as $$
declare q text := '%' || lower(trim(coalesce(p_q, ''))) || '%';
begin
  if not (app.has_perm('allocation.edit') or app.has_perm('job_control')) then
    raise exception 'You can''t choose Job Files.' using errcode = '42501';
  end if;
  return query
  select o.name, o.customer_name, o.consignee, o.bl_number, o.job_location, (o.created_at at time zone 'Africa/Nairobi')::date
    from public.ethos_sales_orders o
   where o.docstatus = 1 and coalesce(o.status, '') not in ('Completed', 'Closed', 'Cancelled')
     and (lower(o.name) like q or lower(coalesce(o.customer_name, '')) like q or lower(coalesce(o.consignee, '')) like q
          or lower(coalesce(o.bl_number, '')) like q or lower(coalesce(o.job_location, '')) like q)
   order by o.created_at desc nulls last
   limit 25;
end
$$;
revoke all on function public.job_file_search(text) from public, anon;
grant execute on function public.job_file_search(text) to authenticated;

-- Set (or clear) the Job File of one allocated truck, or of every truck on its job.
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
  return jsonb_build_object('ok', true, 'changed', n);
end
$$;
revoke all on function public.set_job_file(uuid, text, boolean) from public, anon;
grant execute on function public.set_job_file(uuid, text, boolean) to authenticated;

-- ===========================================================================
-- 4. GPS: 30-minute stops and trips
-- ===========================================================================
create table public.gps_stops (
  id           uuid primary key default gen_random_uuid(),
  truck_id     uuid not null references public.trucks (id),
  started_at   timestamptz not null,
  ended_at     timestamptz not null,
  minutes      int not null,
  geofence_ids bigint[] not null default '{}',  -- GPS sites covering half the stop or more (the app decides which count as known sites)
  place        text,
  lat          double precision,
  lon          double precision,
  unique (truck_id, started_at)
);
create index gps_stops_truck_idx on public.gps_stops (truck_id, started_at);

create table public.gps_trips (
  truck_id    uuid not null references public.trucks (id),
  started_at  timestamptz not null,
  ended_at    timestamptz not null,
  km          numeric(8, 1) not null default 0,
  primary key (truck_id, started_at)
);

do $$
declare t text;
begin
  foreach t in array array['gps_stops', 'gps_trips']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using ((select app.is_active_user()))',
                   t || '_read', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end
$$;

-- When did each truck reach p_km driven after a given time? p_items: [{truck_id, after}]
create or replace function public.gps_km_reached(p_items jsonb, p_km numeric)
returns table (truck_id uuid, after timestamptz, reached_at timestamptz)
language sql stable security invoker set search_path = ''
as $$
  select i.truck_id, i.after,
         (select x.ended_at from (
            select t.ended_at, sum(t.km) over (order by t.started_at) as cum
              from public.gps_trips t
             where t.truck_id = i.truck_id and t.started_at >= i.after and t.started_at < i.after + interval '7 days'
          ) x where x.cum >= p_km order by x.ended_at limit 1)
    from jsonb_to_recordset(p_items) as i(truck_id uuid, after timestamptz)
$$;
grant execute on function public.gps_km_reached(jsonb, numeric) to authenticated;

CREATE OR REPLACE FUNCTION public.gps_ingest(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  r        record;
  v_id     uuid;
  v_type   text;
  n_daily  int := 0;
  n_visits int := 0;
  n_events int := 0;
  n_pos    int := 0;
  n_stops  int := 0;
  n_trips  int := 0;
  n_skip   int := 0;
begin
  -- geofences
  insert into public.gps_geofences (wialon_id, name, site_type)
  select (g ->> 'id')::bigint, g ->> 'name', app.geofence_site_type(g ->> 'name')
    from jsonb_array_elements(coalesce(p -> 'geofences', '[]')) g
  on conflict (wialon_id) do update
     set name = excluded.name,
         site_type = case when gps_geofences.type_locked then gps_geofences.site_type else excluded.site_type end,
         updated_at = now()
   where gps_geofences.name is distinct from excluded.name
      or (not gps_geofences.type_locked and gps_geofences.site_type is distinct from excluded.site_type);

  -- daily figures
  for r in
    select t.id as truck_id, (d ->> 'date')::date as date,
           round(coalesce((d ->> 'km')::numeric, 0), 1) as km,
           round(coalesce((d ->> 'driving_hours')::numeric, 0), 2) as driving_hours,
           round(coalesce((d ->> 'engine_hours')::numeric, 0), 2) as engine_hours,
           round(coalesce((d ->> 'idle_hours')::numeric, 0), 2) as idle_hours,
           coalesce((d ->> 'max_speed')::numeric, 0)::int as max_speed,
           (d ->> 'first_move')::timestamptz as first_move,
           (d ->> 'last_move')::timestamptz as last_move,
           round(coalesce((d ->> 'night_km')::numeric, 0), 1) as night_km
      from jsonb_array_elements(coalesce(p -> 'daily', '[]')) d
      join public.trucks t on t.wialon_unit_id = d ->> 'unit' and t.merged_into_id is null
  loop
    insert into public.gps_daily as g (truck_id, date, km, driving_hours, engine_hours, idle_hours, max_speed,
                                      first_move, last_move, night_km)
    values (r.truck_id, r.date, r.km, r.driving_hours, r.engine_hours, r.idle_hours, r.max_speed,
            r.first_move, r.last_move, r.night_km)
    on conflict (truck_id, date) do update set
      km = excluded.km, driving_hours = excluded.driving_hours, engine_hours = excluded.engine_hours,
      idle_hours = excluded.idle_hours, max_speed = excluded.max_speed, first_move = excluded.first_move,
      last_move = excluded.last_move, night_km = excluded.night_km
    where (g.km, g.driving_hours, g.engine_hours, g.idle_hours, g.max_speed, g.first_move, g.last_move, g.night_km)
          is distinct from
          (excluded.km, excluded.driving_hours, excluded.engine_hours, excluded.idle_hours, excluded.max_speed,
           excluded.first_move, excluded.last_move, excluded.night_km);
    n_daily := n_daily + 1;
  end loop;

  -- site visits (customer, loading, yard, border; 15 minutes or more once merged)
  for r in
    select t.id as truck_id, (v ->> 'geofence_id')::bigint as geofence_id, v ->> 'geofence_name' as geofence_name,
           (v ->> 'arrived_at')::timestamptz as arrived_at, (v ->> 'left_at')::timestamptz as left_at,
           coalesce((v ->> 'ongoing')::boolean, false) as ongoing
      from jsonb_array_elements(coalesce(p -> 'visits', '[]')) v
      join public.trucks t on t.wialon_unit_id = v ->> 'unit' and t.merged_into_id is null
     order by 1, 2, 4
  loop
    -- the site's stored type (set by hand when locked); the name rule only for a site not seen yet
    v_type := coalesce((select g.site_type from public.gps_geofences g where g.wialon_id = r.geofence_id),
                       app.geofence_site_type(r.geofence_name));
    if v_type = 'other' or r.left_at < r.arrived_at then
      n_skip := n_skip + 1;
      continue;
    end if;
    select s.id into v_id
      from public.site_visits s
     where s.truck_id = r.truck_id and s.geofence_id = r.geofence_id
       and s.arrived_at <= r.left_at + interval '10 minutes'
       and s.left_at >= r.arrived_at - interval '10 minutes'
     order by s.arrived_at
     limit 1;
    if v_id is null then
      insert into public.site_visits (truck_id, geofence_id, geofence_name, site_type, arrived_at, left_at, hours, ongoing)
      values (r.truck_id, r.geofence_id, r.geofence_name, v_type, r.arrived_at, r.left_at,
              round((extract(epoch from r.left_at - r.arrived_at) / 3600)::numeric, 2), r.ongoing);
    else
      update public.site_visits s set
        arrived_at    = least(s.arrived_at, r.arrived_at),
        left_at       = greatest(s.left_at, r.left_at),
        hours         = round((extract(epoch from greatest(s.left_at, r.left_at) - least(s.arrived_at, r.arrived_at)) / 3600)::numeric, 2),
        ongoing       = case when r.left_at >= s.left_at then r.ongoing else s.ongoing end,
        geofence_name = r.geofence_name,
        site_type     = v_type
      where s.id = v_id
        and (s.arrived_at, s.left_at, s.ongoing, s.geofence_name, s.site_type) is distinct from
            (least(s.arrived_at, r.arrived_at), greatest(s.left_at, r.left_at),
             case when r.left_at >= s.left_at then r.ongoing else s.ongoing end, r.geofence_name, v_type);
    end if;
    n_visits := n_visits + 1;
  end loop;
  -- pieces shorter than 15 minutes that never grew into a real visit
  delete from public.site_visits s
   where s.hours < 0.25 and not s.ongoing
     and s.left_at < coalesce((p -> 'run' ->> 'to')::timestamptz, now()) - interval '1 hour'
     and s.arrived_at >= coalesce((p -> 'run' ->> 'from')::timestamptz, now()) - interval '2 days';

  -- events: speeding (one per start) and long stops outside geofences (merged when they touch)
  for r in
    select t.id as truck_id, e ->> 'kind' as kind,
           (e ->> 'started_at')::timestamptz as started_at, (e ->> 'ended_at')::timestamptz as ended_at,
           nullif(e ->> 'max_speed', '')::numeric::int as max_speed, nullif(e ->> 'place', '') as place,
           nullif(e ->> 'lat', '')::double precision as lat, nullif(e ->> 'lon', '')::double precision as lon
      from jsonb_array_elements(coalesce(p -> 'events', '[]')) e
      join public.trucks t on t.wialon_unit_id = e ->> 'unit' and t.merged_into_id is null
     where e ->> 'kind' in ('speeding', 'long_stop')
     order by 1, 2, 3
  loop
    v_id := null;
    if r.kind = 'long_stop' then
      select x.id into v_id from public.gps_events x
       where x.truck_id = r.truck_id and x.kind = 'long_stop'
         and x.started_at <= r.ended_at + interval '5 minutes' and x.ended_at >= r.started_at - interval '5 minutes'
       order by x.started_at limit 1;
    end if;
    if v_id is null then
      insert into public.gps_events as x (truck_id, kind, started_at, ended_at, minutes, max_speed, place, lat, lon)
      values (r.truck_id, r.kind, r.started_at, greatest(r.ended_at, r.started_at),
              round(extract(epoch from greatest(r.ended_at, r.started_at) - r.started_at) / 60)::int,
              r.max_speed, r.place, r.lat, r.lon)
      on conflict (truck_id, kind, started_at) do update set
        ended_at = excluded.ended_at, minutes = excluded.minutes, max_speed = excluded.max_speed,
        place = coalesce(excluded.place, x.place), lat = coalesce(excluded.lat, x.lat), lon = coalesce(excluded.lon, x.lon)
      where (x.ended_at, x.minutes, x.max_speed) is distinct from (excluded.ended_at, excluded.minutes, excluded.max_speed);
    else
      update public.gps_events x set
        started_at = least(x.started_at, r.started_at),
        ended_at   = greatest(x.ended_at, r.ended_at),
        minutes    = round(extract(epoch from greatest(x.ended_at, r.ended_at) - least(x.started_at, r.started_at)) / 60)::int,
        place      = coalesce(x.place, r.place), lat = coalesce(x.lat, r.lat), lon = coalesce(x.lon, r.lon)
      where x.id = v_id
        and (x.started_at, x.ended_at) is distinct from (least(x.started_at, r.started_at), greatest(x.ended_at, r.ended_at));
    end if;
    n_events := n_events + 1;
  end loop;

  -- stops of 30 minutes or more (job start rule) and trips with their km (50 km rule)
  for r in
    select t.id as truck_id, (s ->> 'started_at')::timestamptz as started_at, (s ->> 'ended_at')::timestamptz as ended_at,
           coalesce((select array_agg(g::bigint) from jsonb_array_elements_text(coalesce(s -> 'geofence_ids', '[]')) g), '{}') as geofence_ids,
           nullif(s ->> 'place', '') as place,
           nullif(s ->> 'lat', '')::double precision as lat, nullif(s ->> 'lon', '')::double precision as lon
      from jsonb_array_elements(coalesce(p -> 'stops', '[]')) s
      join public.trucks t on t.wialon_unit_id = s ->> 'unit' and t.merged_into_id is null
  loop
    insert into public.gps_stops as x (truck_id, started_at, ended_at, minutes, geofence_ids, place, lat, lon)
    values (r.truck_id, r.started_at, greatest(r.ended_at, r.started_at),
            round(extract(epoch from greatest(r.ended_at, r.started_at) - r.started_at) / 60)::int,
            r.geofence_ids, r.place, r.lat, r.lon)
    on conflict (truck_id, started_at) do update set
      ended_at = excluded.ended_at, minutes = excluded.minutes, geofence_ids = excluded.geofence_ids,
      place = coalesce(excluded.place, x.place), lat = coalesce(excluded.lat, x.lat), lon = coalesce(excluded.lon, x.lon)
    where (x.ended_at, x.geofence_ids) is distinct from (excluded.ended_at, excluded.geofence_ids);
    n_stops := n_stops + 1;
  end loop;

  for r in
    select t.id as truck_id, (x ->> 'started_at')::timestamptz as started_at, (x ->> 'ended_at')::timestamptz as ended_at,
           round(coalesce((x ->> 'km')::numeric, 0), 1) as km
      from jsonb_array_elements(coalesce(p -> 'trips', '[]')) x
      join public.trucks t on t.wialon_unit_id = x ->> 'unit' and t.merged_into_id is null
  loop
    insert into public.gps_trips as g (truck_id, started_at, ended_at, km)
    values (r.truck_id, r.started_at, greatest(r.ended_at, r.started_at), r.km)
    on conflict (truck_id, started_at) do update set ended_at = excluded.ended_at, km = excluded.km
    where (g.ended_at, g.km) is distinct from (excluded.ended_at, excluded.km);
    n_trips := n_trips + 1;
  end loop;

  -- last positions (never go back in time)
  for r in
    select t.id as truck_id, (x ->> 'at')::timestamptz as at, (x ->> 'lat')::double precision as lat,
           (x ->> 'lon')::double precision as lon, nullif(x ->> 'place', '') as place,
           coalesce((x ->> 'speed')::numeric, 0)::int as speed
      from jsonb_array_elements(coalesce(p -> 'positions', '[]')) x
      join public.trucks t on t.wialon_unit_id = x ->> 'unit' and t.merged_into_id is null
     where x ->> 'at' is not null
  loop
    insert into public.gps_last_position as g (truck_id, at, lat, lon, place, speed)
    values (r.truck_id, r.at, r.lat, r.lon, r.place, r.speed)
    on conflict (truck_id) do update set
      at = excluded.at, lat = excluded.lat, lon = excluded.lon,
      place = coalesce(excluded.place, case when (g.lat, g.lon) = (excluded.lat, excluded.lon) then g.place end),
      speed = excluded.speed
    where excluded.at > g.at;
    n_pos := n_pos + 1;
  end loop;

  insert into public.gps_sync_log (mode, ok, detail)
  values (coalesce(p -> 'run' ->> 'mode', 'manual'), true,
          jsonb_build_object('from', p -> 'run' -> 'from', 'to', p -> 'run' -> 'to', 'daily', n_daily,
                             'visits', n_visits, 'events', n_events, 'positions', n_pos, 'stops', n_stops, 'trips', n_trips, 'skipped', n_skip));
  -- keep the log short
  delete from public.gps_sync_log where at < now() - interval '30 days';

  return jsonb_build_object('ok', true, 'daily', n_daily, 'visits', n_visits, 'events', n_events,
                            'positions', n_pos, 'stops', n_stops, 'trips', n_trips, 'skipped', n_skip);
end
$function$;


-- ===========================================================================
-- 5. ethos-sync schedule (same protection as gps-sync: the Vault secret gps_sync_secret)
-- ===========================================================================
create or replace function app.ethos_sync_call(p_mode text) returns bigint
language plpgsql security definer set search_path = ''
as $$
declare
  v_url    text;
  v_secret text;
begin
  if to_regclass('vault.decrypted_secrets') is null or to_regnamespace('net') is null then
    return null;
  end if;
  execute $q$select max(decrypted_secret) filter (where name = 'ethos_sync_url'),
                    max(decrypted_secret) filter (where name = 'gps_sync_secret')
               from vault.decrypted_secrets where name in ('ethos_sync_url', 'gps_sync_secret')$q$
    into v_url, v_secret;
  if v_url is null or v_secret is null then
    return null;
  end if;
  return net.http_post(
    url := v_url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-gps-sync-secret', v_secret),
    body := jsonb_build_object('mode', p_mode),
    timeout_milliseconds := 120000
  );
end
$$;
revoke all on function app.ethos_sync_call(text) from public, anon, authenticated;

do $$
begin
  if exists (select from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('ethos-changed', '10,40 * * * *', $c$select app.ethos_sync_call('changed')$c$);
  end if;
end
$$;
