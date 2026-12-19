-- Rollback for 20261221000100_ethos_invoices.sql (Ethos invoices, customers, drivers). Run as one transaction.
-- Deletes nothing: the four Ethos copy tables move to schema rollback_stage1a_invoices, out of the app's reach.
-- Spellings the sync added to client_ethos_names stay (they wait as 'pending' and harm nothing).
-- Before running it, put back ethos-sync v2 (supabase/rollback/stage1a-invoices/functions/ethos-sync), so no
-- sync calls ethos_ingest_extra after it is gone.
begin;

-- 1. The old ethos_driver_list (from 20261220000100)
drop function public.ethos_driver_list();
create function public.ethos_driver_list() returns table (
  source_system text, ethos_id text, ethos_name text, notes int, trips int, last_seen date,
  plates text[], truck_bases text[], driver_id uuid, driver_name text, linked_by_name text, linked_at timestamptz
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
  ), agg as (
    select u.s, u.e, (array_agg(u.nm order by u.d desc nulls last) filter (where u.nm is not null))[1] nm,
           sum(u.dn)::int dn, sum(u.dt)::int dt, max(u.d) d,
           (array_agg(distinct u.plate) filter (where u.plate is not null))[1:6] plates,
           array_agg(distinct k.base_id) filter (where k.base_id is not null) bases
      from uses u left join public.trucks k on k.id = u.truck_id
     group by u.s, u.e
  )
  select a.s, a.e, a.nm, a.dn, a.dt, a.d, a.plates, a.bases, l.driver_id, dr.full_name, pr.full_name, l.linked_at
    from agg a
    left join public.driver_ethos_ids l on l.source_system = a.s and l.ethos_id = a.e
    left join public.drivers dr on dr.id = l.driver_id
    left join public.profiles pr on pr.id = l.linked_by
   order by (l.id is null) desc, a.d desc nulls last, a.nm;
end
$$;
revoke all on function public.ethos_driver_list() from public, anon;
grant execute on function public.ethos_driver_list() to authenticated;

-- 2. The old truck linking (from 20261216000300)
create or replace function app.ethos_link_truck() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.ethos_delivery_notes n set truck_id = new.id where n.plate = new.plate and n.truck_id is null;
  update public.ethos_delivery_trips n set truck_id = new.id where n.plate = new.plate and n.truck_id is null;
  return new;
end
$$;

-- 3. Ingest and spelling trigger
drop function public.ethos_ingest_extra(jsonb);
drop trigger client_ethos_names on public.ethos_customers;
drop trigger client_ethos_names on public.ethos_sales_invoices;
drop function app.ethos_customer_names();

-- 4. Move the copies aside (rows kept)
create schema rollback_stage1a_invoices;
revoke all on schema rollback_stage1a_invoices from public, anon, authenticated;
alter table public.ethos_invoice_items set schema rollback_stage1a_invoices;
alter table public.ethos_sales_invoices set schema rollback_stage1a_invoices;
alter table public.ethos_customers set schema rollback_stage1a_invoices;
alter table public.ethos_drivers set schema rollback_stage1a_invoices;

commit;
