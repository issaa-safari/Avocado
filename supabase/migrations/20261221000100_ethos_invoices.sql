-- Stage 1A, part 2: Ethos Sales Invoices, Customers and Drivers (built 19/12/2026).
-- The Ethos key can read all three since 19/12/2026 (checked with ethos-check mode "access").
--
--  1. ethos_sales_invoices + ethos_invoice_items: read-only copy of each invoice's number, customer,
--     consignee, dates, status, amended / return links, BL and Job File, and for each line only the
--     linked Job File, delivery note, vehicle and slip reference. NO rates, amounts or totals.
--     Read only with job_control (Finance and dispatchers: no access). Not in the audit log.
--  2. ethos_customers: Ethos's customer list (names, group, type, disabled). Each name joins the
--     cargo-owner spellings waiting for approval (client_ethos_names). Read with Master data or Job control.
--  3. ethos_drivers: Ethos's driver list (ID, name, status, phone). Read with Master data or Job control.
--     The driver mapping list now shows every Ethos driver, with the Ethos phone and status.
--  4. Written only by ethos-sync (service role) through ethos_ingest_extra. The existing ethos_ingest
--     (orders, notes, trips) is not changed.

-- ===========================================================================
-- 1. Invoices
-- ===========================================================================
create table public.ethos_sales_invoices (
  name           text primary key,                  -- ACC-SINV-2026-00287
  source_system  text not null default 'ethos-apft',
  docstatus      int not null,
  status         text,
  customer       text,
  customer_name  text,
  consignee      text,
  posting_date   date,
  due_date       date,
  is_return      boolean not null default false,
  is_debit_note  boolean not null default false,
  return_against text,
  amended_from   text,
  bl_number      text,
  so_name        text,                              -- custom_so
  created_at     timestamptz,
  modified_at    timestamptz,
  synced_at      timestamptz not null default now()
);
create index ethos_sales_invoices_so_idx on public.ethos_sales_invoices (so_name);
create index ethos_sales_invoices_date_idx on public.ethos_sales_invoices (posting_date);

create table public.ethos_invoice_items (
  invoice_name   text not null references public.ethos_sales_invoices (name) on delete cascade,
  idx            int not null,
  so_name        text,                              -- sales_order
  dn_name        text,                              -- delivery_note
  plate          text,                              -- custom_vehicle, normalised
  truck_id       uuid references public.trucks (id),
  slip_ref       text,                              -- custom_delivery_note_ref
  primary key (invoice_name, idx)
);
create index ethos_invoice_items_so_idx on public.ethos_invoice_items (so_name);
create index ethos_invoice_items_dn_idx on public.ethos_invoice_items (dn_name);
create index ethos_invoice_items_truck_idx on public.ethos_invoice_items (truck_id);

-- ===========================================================================
-- 2. Customers, 3. Drivers
-- ===========================================================================
create table public.ethos_customers (
  name           text primary key,
  source_system  text not null default 'ethos-apft',
  customer_name  text,
  customer_group text,
  customer_type  text,
  territory      text,
  disabled       boolean not null default false,
  created_at     timestamptz,
  modified_at    timestamptz,
  synced_at      timestamptz not null default now()
);

create table public.ethos_drivers (
  name           text primary key,                  -- HR-DRI-2026-00060
  source_system  text not null default 'ethos-apft',
  full_name      text,
  status         text,
  phone          text,                              -- cell_number
  created_at     timestamptz,
  modified_at    timestamptz,
  synced_at      timestamptz not null default now()
);

-- Customer names join the spellings waiting for approval.
create or replace function app.ethos_customer_names() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.client_ethos_names (source_system, ethos_name)
  select new.source_system, trim(x) from unnest(array[new.customer_name]) x
   where length(trim(coalesce(x, ''))) > 0
  on conflict (source_system, ethos_name) do nothing;
  return new;
end
$$;
create trigger client_ethos_names after insert or update of customer_name on public.ethos_customers
  for each row execute function app.ethos_customer_names();
create trigger client_ethos_names after insert or update of customer_name, consignee on public.ethos_sales_invoices
  for each row execute function app.ethos_note_client_names();

-- ===========================================================================
-- Access: no audit (Ethos copies). Invoices job_control only.
-- ===========================================================================
alter table public.ethos_sales_invoices enable row level security;
alter table public.ethos_invoice_items enable row level security;
alter table public.ethos_customers enable row level security;
alter table public.ethos_drivers enable row level security;
create policy ethos_sales_invoices_read on public.ethos_sales_invoices for select to authenticated
  using ((select app.has_perm('job_control')));
create policy ethos_invoice_items_read on public.ethos_invoice_items for select to authenticated
  using ((select app.has_perm('job_control')));
create policy ethos_customers_read on public.ethos_customers for select to authenticated
  using ((select app.has_perm('master_data') or app.has_perm('job_control')));
create policy ethos_drivers_read on public.ethos_drivers for select to authenticated
  using ((select app.has_perm('master_data') or app.has_perm('job_control')));
grant select on public.ethos_sales_invoices, public.ethos_invoice_items, public.ethos_customers, public.ethos_drivers to authenticated;
grant all on public.ethos_sales_invoices, public.ethos_invoice_items, public.ethos_customers, public.ethos_drivers to service_role;

-- A truck added to the fleet later links its invoice lines too (same as 20261216000300, plus invoice lines).
create or replace function app.ethos_link_truck() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.ethos_delivery_notes n set truck_id = new.id where n.plate = new.plate and n.truck_id is null;
  update public.ethos_delivery_trips n set truck_id = new.id where n.plate = new.plate and n.truck_id is null;
  update public.ethos_invoice_items n set truck_id = new.id where n.plate = new.plate and n.truck_id is null;
  return new;
end
$$;

-- ===========================================================================
-- 4. Ingest (service role only)
-- ===========================================================================
-- p: {invoices: [{..., items?: [...]}], customers: [...], drivers: [...], state: {doctype: last_modified}}
-- An invoice sent with items replaces its lines; without items its lines are kept.
create or replace function public.ethos_ingest_extra(p jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  d jsonb; i jsonb; k text;
  n_inv int := 0; n_items int := 0; n_cus int := 0; n_drv int := 0;
begin
  for d in select * from jsonb_array_elements(coalesce(p -> 'invoices', '[]')) loop
    insert into public.ethos_sales_invoices as x (name, docstatus, status, customer, customer_name, consignee, posting_date,
      due_date, is_return, is_debit_note, return_against, amended_from, bl_number, so_name, created_at, modified_at, synced_at)
    values (d ->> 'name', (d ->> 'docstatus')::int, d ->> 'status', d ->> 'customer', d ->> 'customer_name', d ->> 'consignee',
      nullif(d ->> 'posting_date', '')::date, nullif(d ->> 'due_date', '')::date,
      coalesce((d ->> 'is_return')::boolean, false), coalesce((d ->> 'is_debit_note')::boolean, false),
      nullif(d ->> 'return_against', ''), nullif(d ->> 'amended_from', ''), d ->> 'bl_number', nullif(d ->> 'so_name', ''),
      nullif(d ->> 'created_at', '')::timestamptz, nullif(d ->> 'modified_at', '')::timestamptz, now())
    on conflict (name) do update set docstatus = excluded.docstatus, status = excluded.status, customer = excluded.customer,
      customer_name = excluded.customer_name, consignee = excluded.consignee, posting_date = excluded.posting_date,
      due_date = excluded.due_date, is_return = excluded.is_return, is_debit_note = excluded.is_debit_note,
      return_against = excluded.return_against, amended_from = excluded.amended_from, bl_number = excluded.bl_number,
      so_name = excluded.so_name, created_at = excluded.created_at, modified_at = excluded.modified_at, synced_at = now();
    if jsonb_typeof(d -> 'items') = 'array' then
      delete from public.ethos_invoice_items where invoice_name = d ->> 'name';
      for i in select * from jsonb_array_elements(d -> 'items') loop
        insert into public.ethos_invoice_items (invoice_name, idx, so_name, dn_name, plate, truck_id, slip_ref)
        values (d ->> 'name', (i ->> 'idx')::int, nullif(i ->> 'so_name', ''), nullif(i ->> 'dn_name', ''),
          app.normalize_plate(i ->> 'plate'),
          (select t.id from public.trucks t where t.plate = app.normalize_plate(i ->> 'plate') and t.merged_into_id is null),
          nullif(i ->> 'slip_ref', ''))
        on conflict (invoice_name, idx) do nothing;
        n_items := n_items + 1;
      end loop;
    end if;
    n_inv := n_inv + 1;
  end loop;

  for d in select * from jsonb_array_elements(coalesce(p -> 'customers', '[]')) loop
    insert into public.ethos_customers as x (name, customer_name, customer_group, customer_type, territory, disabled,
      created_at, modified_at, synced_at)
    values (d ->> 'name', d ->> 'customer_name', d ->> 'customer_group', d ->> 'customer_type', d ->> 'territory',
      coalesce((d ->> 'disabled')::boolean, false), nullif(d ->> 'created_at', '')::timestamptz,
      nullif(d ->> 'modified_at', '')::timestamptz, now())
    on conflict (name) do update set customer_name = excluded.customer_name, customer_group = excluded.customer_group,
      customer_type = excluded.customer_type, territory = excluded.territory, disabled = excluded.disabled,
      created_at = excluded.created_at, modified_at = excluded.modified_at, synced_at = now();
    n_cus := n_cus + 1;
  end loop;

  for d in select * from jsonb_array_elements(coalesce(p -> 'drivers', '[]')) loop
    insert into public.ethos_drivers as x (name, full_name, status, phone, created_at, modified_at, synced_at)
    values (d ->> 'name', d ->> 'full_name', d ->> 'status', nullif(d ->> 'phone', ''),
      nullif(d ->> 'created_at', '')::timestamptz, nullif(d ->> 'modified_at', '')::timestamptz, now())
    on conflict (name) do update set full_name = excluded.full_name, status = excluded.status, phone = excluded.phone,
      created_at = excluded.created_at, modified_at = excluded.modified_at, synced_at = now();
    n_drv := n_drv + 1;
  end loop;

  for k in select jsonb_object_keys(coalesce(p -> 'state', '{}')) loop
    insert into public.ethos_sync_state (doctype, last_modified, updated_at) values (k, p -> 'state' ->> k, now())
    on conflict (doctype) do update set last_modified = excluded.last_modified, updated_at = now();
  end loop;

  return jsonb_build_object('ok', true, 'invoices', n_inv, 'invoice_items', n_items, 'customers', n_cus, 'drivers', n_drv);
end
$$;
revoke all on function public.ethos_ingest_extra(jsonb) from public, anon, authenticated;
grant execute on function public.ethos_ingest_extra(jsonb) to service_role;

-- ===========================================================================
-- Driver mapping list: every Ethos driver (from notes, trips and Ethos's driver list), with the
-- Ethos phone and status. Same as 20261220000100 plus ethos_phone and ethos_status.
-- ===========================================================================
drop function public.ethos_driver_list();
create function public.ethos_driver_list() returns table (
  source_system text, ethos_id text, ethos_name text, notes int, trips int, last_seen date,
  plates text[], truck_bases text[], driver_id uuid, driver_name text, linked_by_name text, linked_at timestamptz,
  ethos_phone text, ethos_status text
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_master_data();
  return query
  with uses as (
    select n.source_system s, n.driver e, n.driver_name nm, 1 dn, 0 dt, n.posting_date d, n.truck_id, n.plate
      from public.ethos_delivery_notes n where n.driver is not null and n.docstatus < 2
    union all
    select t.source_system, t.driver, t.driver_name, 0, 1, (t.departure_time at time zone 'Africa/Nairobi')::date, t.truck_id, t.plate
      from public.ethos_delivery_trips t where t.driver is not null and t.docstatus < 2
    union all
    select r.source_system, r.name, r.full_name, 0, 0, null::date, null::uuid, null::text from public.ethos_drivers r
  ), agg as (
    select u.s, u.e, (array_agg(u.nm order by u.d desc nulls last) filter (where u.nm is not null))[1] nm,
           sum(u.dn)::int dn, sum(u.dt)::int dt, max(u.d) d,
           (array_agg(distinct u.plate) filter (where u.plate is not null))[1:6] plates,
           array_agg(distinct k.base_id) filter (where k.base_id is not null) bases
      from uses u left join public.trucks k on k.id = u.truck_id
     group by u.s, u.e
  )
  select a.s, a.e, coalesce(r.full_name, a.nm), a.dn, a.dt, a.d, a.plates, a.bases, l.driver_id, dr.full_name, pr.full_name, l.linked_at,
         r.phone, r.status
    from agg a
    left join public.ethos_drivers r on r.source_system = a.s and r.name = a.e
    left join public.driver_ethos_ids l on l.source_system = a.s and l.ethos_id = a.e
    left join public.drivers dr on dr.id = l.driver_id
    left join public.profiles pr on pr.id = l.linked_by
   order by (l.id is null) desc, a.d desc nulls last, coalesce(r.full_name, a.nm);
end
$$;
revoke all on function public.ethos_driver_list() from public, anon;
grant execute on function public.ethos_driver_list() to authenticated;
