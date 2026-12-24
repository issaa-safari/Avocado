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
create table public.ct_erp_companies(company text primary key,enabled boolean not null default false,display_name text not null);
alter table public.ct_erp_companies enable row level security;
create policy ct_erp_companies_read on public.ct_erp_companies for select to authenticated using ((select app.has_perm('job_control')) or (select app.has_perm('users')));
revoke all on public.ct_erp_companies from public,anon,authenticated;
grant select on public.ct_erp_companies to authenticated;
grant all on public.ct_erp_companies to service_role;
insert into public.ct_erp_companies(company,enabled,display_name) values ('Autoports Freight Terminal',true,'Auto Trucks / Autoports unified operations');
alter table public.ethos_sales_orders add column company text, add column diesel_sale boolean, add column vessel_name text, add column detail_synced_at timestamptz;
alter table public.ethos_delivery_notes add column company text, add column detail_synced_at timestamptz;
alter table public.ethos_delivery_trips add column company text, add column detail_synced_at timestamptz;
alter table public.ethos_sales_invoices add column company text, add column detail_synced_at timestamptz;
create index ct_ethos_so_company on public.ethos_sales_orders(company,docstatus,diesel_sale);
create index ct_ethos_dn_company on public.ethos_delivery_notes(company,posting_date);
create index ct_ethos_dt_company on public.ethos_delivery_trips(company,departure_time);
create table public.ct_erp_dn_items(
  dn_name text not null references public.ethos_delivery_notes(name) on delete cascade,
  idx integer not null, source_item_id text, against_sales_order text, so_detail text, item_code text,
  qty numeric,uom text,plate text,trailer text,driver_id text,route text,
  primary key(dn_name,idx)
);
create index ct_erp_dn_item_order on public.ct_erp_dn_items(against_sales_order);
create table public.ct_erp_trip_stops(
  trip_name text not null references public.ethos_delivery_trips(name) on delete cascade,
  idx integer not null,source_stop_id text,delivery_note text,customer text,customer_address text,
  estimated_arrival timestamptz,visited boolean,lat double precision check(lat between -90 and 90),lon double precision check(lon between -180 and 180),
  primary key(trip_name,idx)
);
create index ct_erp_trip_stop_note on public.ct_erp_trip_stops(delivery_note);
alter table public.ct_erp_dn_items enable row level security; alter table public.ct_erp_trip_stops enable row level security;
create policy ct_erp_dn_items_read on public.ct_erp_dn_items for select to authenticated using ((select app.has_perm('job_control')));
create policy ct_erp_trip_stops_read on public.ct_erp_trip_stops for select to authenticated using ((select app.has_perm('job_control')));
revoke all on public.ct_erp_dn_items,public.ct_erp_trip_stops from public,anon,authenticated;
grant select on public.ct_erp_dn_items,public.ct_erp_trip_stops to authenticated;
grant all on public.ct_erp_dn_items,public.ct_erp_trip_stops to service_role;
-- Preserve original ingestion rules while atomically recording company and child-level links.
create function public.ct_ethos_ingest(p jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare d jsonb; r jsonb;
begin
 for d in select value from jsonb_array_elements(coalesce(p->'orders','[]')) union all select value from jsonb_array_elements(coalesce(p->'notes','[]')) union all select value from jsonb_array_elements(coalesce(p->'trips','[]'))
 loop
  if not exists(select 1 from public.ct_erp_companies c where c.company = d->>'company' and c.enabled) then raise exception 'ERP transaction has unapproved company'; end if;
 end loop;
 -- Document references cannot silently overwrite records of a different company.
 if exists(select 1 from jsonb_array_elements(coalesce(p->'orders','[]')) x join public.ethos_sales_orders z on z.name=x->>'name' where z.company is not null and z.company <> x->>'company') or
    exists(select 1 from jsonb_array_elements(coalesce(p->'notes','[]')) x join public.ethos_delivery_notes z on z.name=x->>'name' where z.company is not null and z.company <> x->>'company') or
    exists(select 1 from jsonb_array_elements(coalesce(p->'trips','[]')) x join public.ethos_delivery_trips z on z.name=x->>'name' where z.company is not null and z.company <> x->>'company') then raise exception 'ERP document ID conflicts across companies'; end if;
 r:=public.ethos_ingest(p);
 for d in select value from jsonb_array_elements(coalesce(p->'orders','[]')) loop
  update public.ethos_sales_orders set company=d->>'company', diesel_sale=(d->>'diesel_sale')::boolean,vessel_name=d->>'vessel_name',
   detail_synced_at=case when jsonb_typeof(d->'items')='array' then now() else detail_synced_at end where name=d->>'name';
 end loop;
 for d in select value from jsonb_array_elements(coalesce(p->'notes','[]')) loop
  update public.ethos_delivery_notes set company=d->>'company', detail_synced_at=case when jsonb_typeof(d->'note_items')='array' then now() else detail_synced_at end where name=d->>'name';
  if jsonb_typeof(d->'note_items')='array' then
   delete from public.ct_erp_dn_items where dn_name=d->>'name';
   insert into public.ct_erp_dn_items(dn_name,idx,source_item_id,against_sales_order,so_detail,item_code,qty,uom,plate,trailer,driver_id,route)
   select d->>'name',i.idx,i.source_item_id,i.against_sales_order,i.so_detail,i.item_code,i.qty,i.uom,i.plate,i.trailer,i.driver_id,i.route
   from jsonb_to_recordset(d->'note_items') as i(idx int,source_item_id text,against_sales_order text,so_detail text,item_code text,qty numeric,uom text,plate text,trailer text,driver_id text,route text);
  end if;
 end loop;
 for d in select value from jsonb_array_elements(coalesce(p->'trips','[]')) loop
  update public.ethos_delivery_trips set company=d->>'company',detail_synced_at=case when jsonb_typeof(d->'delivery_stops')='array' then now() else detail_synced_at end where name=d->>'name';
  if jsonb_typeof(d->'delivery_stops')='array' then
   delete from public.ct_erp_trip_stops where trip_name=d->>'name';
   insert into public.ct_erp_trip_stops(trip_name,idx,source_stop_id,delivery_note,customer,customer_address,estimated_arrival,visited,lat,lon)
   select d->>'name',i.idx,i.source_stop_id,i.delivery_note,i.customer,i.customer_address,i.estimated_arrival,i.visited,i.lat,i.lon
   from jsonb_to_recordset(d->'delivery_stops') as i(idx int,source_stop_id text,delivery_note text,customer text,customer_address text,estimated_arrival timestamptz,visited boolean,lat double precision,lon double precision);
  end if;
 end loop;
 return r;
end $$;
revoke all on function public.ct_ethos_ingest(jsonb) from public,anon,authenticated;
grant execute on function public.ct_ethos_ingest(jsonb) to service_role;
revoke execute on function public.ethos_ingest(jsonb) from service_role;
create function public.ct_ethos_ingest_extra(p jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare d jsonb;r jsonb;
begin
 for d in select value from jsonb_array_elements(coalesce(p->'invoices','[]')) loop
  if not exists(select 1 from public.ct_erp_companies c where c.company=d->>'company' and c.enabled) then raise exception 'Unapproved ERP company';end if;
  if exists(select 1 from public.ethos_sales_invoices x where x.name=d->>'name' and x.company is not null and x.company<>d->>'company') then raise exception 'Invoice ID conflict';end if;
 end loop;
 r:=public.ethos_ingest_extra(p);
 for d in select value from jsonb_array_elements(coalesce(p->'invoices','[]')) loop
  update public.ethos_sales_invoices set company=d->>'company',detail_synced_at=case when jsonb_typeof(d->'items')='array' then now() else detail_synced_at end where name=d->>'name';
 end loop;
 return r;
end $$;
revoke all on function public.ct_ethos_ingest_extra(jsonb) from public,anon,authenticated;
grant execute on function public.ct_ethos_ingest_extra(jsonb) to service_role;
revoke execute on function public.ethos_ingest_extra(jsonb) from service_role;
CREATE OR REPLACE FUNCTION public.job_file_find(p_q text DEFAULT ''::text, p_client uuid DEFAULT NULL::uuid)
 RETURNS TABLE(name text, payer text, consignee text, owner_ids uuid[], owner_names text, bl_number text, containers text, description text, job_location text, created date, used_days integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  q text := lower(trim(coalesce(p_q, '')));
  v_today date := (now() at time zone 'Africa/Nairobi')::date;
begin
  perform app.require_job_file_reader();
  return query
  with open as (
    select o.*, app.file_owner_clients(o.name) owners,
           (select string_agg(distinct i.container_no, ', ') from public.ethos_so_items i
             where i.so_name = o.name and nullif(trim(i.container_no), '') is not null) conts
      from public.ethos_sales_orders o
     where o.docstatus = 1 and coalesce(o.status, '') not in ('Completed', 'Closed', 'Cancelled')
       and o.company in (select c.company from public.ct_erp_companies c where c.enabled)
       and o.diesel_sale is false and coalesce(o.delivery_status,'') <> 'Fully Delivered' and coalesce(o.per_delivered,0) < 100
       and app.job_file_current(o.name) = o.name
  )
  select o.name, o.customer_name, o.consignee, o.owners,
         (select string_agg(c.name, ' / ' order by c.name) from public.clients c where c.id = any (o.owners)),
         o.bl_number, o.conts, left(o.description, 160), o.job_location,
         (o.created_at at time zone 'Africa/Nairobi')::date,
         (select count(distinct t.date)::int from public.allocation_trucks t
           where app.job_file_base(t.job_file) = app.job_file_base(o.name) and t.date >= v_today - 30)
    from open o
   where (p_client is null or p_client = any (o.owners))
     and (q = '' or lower(o.name) like '%' || q || '%'
          or lower(coalesce(o.customer_name, '')) like '%' || q || '%'
          or lower(coalesce(o.consignee, '')) like '%' || q || '%'
          or lower(coalesce(o.bl_number, '')) like '%' || q || '%'
          or lower(coalesce(o.job_location, '')) like '%' || q || '%'
          or lower(coalesce(o.description, '')) like '%' || q || '%'
          or lower(coalesce(o.conts, '')) like '%' || q || '%'
          or exists (select 1 from public.clients c where c.id = any (o.owners) and lower(c.name) like '%' || q || '%'))
   order by 11 desc, o.created_at desc nulls last
   limit 30;
end
$function$
;
create function app.ct_validate_new_job_file() returns trigger language plpgsql set search_path='' security definer as $$
begin
 if TG_OP='UPDATE' and new.job_file is not distinct from old.job_file then return new;end if;
 if new.job_file is null then return new;end if;
 if not exists(select 1 from public.ethos_sales_orders o join public.ct_erp_companies c on c.company=o.company and c.enabled where o.name=new.job_file and o.docstatus=1 and o.diesel_sale is false and coalesce(o.status,'') not in ('Closed','Completed','Cancelled') and coalesce(o.delivery_status,'') <> 'Fully Delivered' and coalesce(o.per_delivered,0)<100) then
  raise exception 'Choose an approved open transport job file (or No job file created).';
 end if;
 return new;
end $$;
create trigger ct_validate_new_job_file before insert or update of job_file on public.allocation_trucks for each row execute function app.ct_validate_new_job_file();
revoke execute on function app.ct_validate_new_job_file() from public,anon,authenticated;
revoke all on public.ethos_retry from anon;
