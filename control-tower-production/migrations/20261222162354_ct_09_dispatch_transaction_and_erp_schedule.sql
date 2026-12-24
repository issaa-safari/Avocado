create function public.ct_dispatch_job_files() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare r jsonb;
begin
 perform app.require_job_file_reader();
 with open as (select o.*,app.file_owner_clients(o.name) owners from public.ethos_sales_orders o join public.ct_erp_companies c on c.company=o.company and c.enabled where o.docstatus=1 and o.diesel_sale is false and coalesce(o.status,'') not in ('Closed','Cancelled','Completed') and coalesce(o.delivery_status,'')<>'Fully Delivered' and coalesce(o.per_delivered,0)<100 and app.job_file_current(o.name)=o.name)
 select jsonb_build_object('files',coalesce(jsonb_agg(jsonb_build_object('name',o.name,'clientId',o.owners[1],'location',o.job_location,'bl',o.bl_number,'status',o.status,'company',o.company,'description',left(o.description,160),'vessel',o.vessel_name,'perDelivered',o.per_delivered) order by o.name desc) filter(where cardinality(o.owners)=1),'[]'::jsonb),'unresolved',count(*) filter(where cardinality(o.owners)<>1)) into r from open o;
 return r;
end $$;
revoke all on function public.ct_dispatch_job_files() from public,anon;grant execute on function public.ct_dispatch_job_files() to authenticated;
create or replace function app.ct_validate_new_job_file() returns trigger language plpgsql set search_path='' security definer as $$
begin
 if TG_OP='UPDATE' and new.job_file is not distinct from old.job_file then return new;end if;
 if new.job_file is null then return new;end if;
 if not exists(select 1 from public.ethos_sales_orders o join public.ct_erp_companies c on c.company=o.company and c.enabled where o.name=new.job_file and o.docstatus=1 and o.diesel_sale is false and coalesce(o.status,'') not in ('Closed','Completed','Cancelled') and coalesce(o.delivery_status,'') <> 'Fully Delivered' and coalesce(o.per_delivered,0)<100) then raise exception 'Choose an approved open transport job file (or No job file created).';end if;
 new.job_file_state:=null;return new;
end $$;
create function public.ct_save_allocation_plan(p jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare j jsonb;t jsonb;r jsonb; i int:=0;v_job uuid; a public.allocation_trucks;f text;st text;v_msg text;v_client uuid;v_plate text;
begin
 if not app.can_write_allocations(p->>'base_id',(p->>'date')::date) then return jsonb_build_object('ok',false,'errors',jsonb_build_array(jsonb_build_object('message','Not authorized for this base and date.')));end if;
 begin
  r:=public.save_allocation_plan(p);
  if not coalesce((r->>'ok')::boolean,false) then raise exception using errcode='PZ001',message='Allocation validation failed';end if;
  for j in select value from jsonb_array_elements(coalesce(p->'jobs','[]')) loop
   i:=i+1;v_job:=(r->'job_ids'->>(i-1))::uuid;
   continue when v_job is null or coalesce((j->>'removed')::boolean,false);
   select client_id into v_client from public.allocation_jobs where id=v_job and date=(p->>'date')::date and base_id=p->>'base_id';
   for t in select value from jsonb_array_elements(coalesce(j->'trucks','[]')) loop
    continue when nullif(t->>'truck_id','') is null;
    select * into a from public.allocation_trucks where job_id=v_job and truck_id=(t->>'truck_id')::uuid and status='active';
    if not found then raise exception 'Truck allocation missing after save';end if;
    f:=nullif(trim(t->>'file_choice'),'');st:=null;
    if f='__NO_FILE__' then f:=null;st:='none_yet';elsif f='__NOT_SURE__' then f:=null;st:='not_sure';elsif f is null then raise exception 'Select a job file or No job file created';else
     f:=upper(f);f:=coalesce(app.job_file_current(f),f);v_msg:=app.file_owner_problem(f,v_client);
     if v_msg is not null then raise exception '%',v_msg;end if;
    end if;
    if a.job_file is distinct from f or a.job_file_state is distinct from st then
     update public.allocation_trucks set job_file=f,job_file_state=st where id=a.id;
     select plate into v_plate from public.trucks where id=a.truck_id;
     insert into public.allocation_changes(date,base_id,job_id,allocation_truck_id,kind,detail)
     values(a.date,a.base_id,a.job_id,a.id,'job_file_changed',v_plate||': Job File '||coalesce(a.job_file,a.job_file_state,'not selected')||' → '||coalesce(f,st,'not selected'));
    end if;
   end loop;
  end loop;
 exception when sqlstate 'PZ001' then return r;
 end;
 return r;
end $$;
revoke all on function public.ct_save_allocation_plan(jsonb) from public,anon;
grant execute on function public.ct_save_allocation_plan(jsonb) to authenticated;
revoke execute on function public.save_allocation_plan(jsonb) from authenticated;
revoke insert,update,delete on public.allocation_jobs,public.allocation_trucks,public.shift_reports,public.trip_lines from authenticated;
-- Automatic incoming ERP refreshes, staggered to limit provider traffic.
select cron.schedule('ct-erp-orders','3,33 * * * *',$cron$select app.ct_request_sync('ethos-sync','{"mode":"changed","part":"orders"}'::jsonb)$cron$);
select cron.schedule('ct-erp-notes','6,36 * * * *',$cron$select app.ct_request_sync('ethos-sync','{"mode":"changed","part":"notes"}'::jsonb)$cron$);
select cron.schedule('ct-erp-trips','8,38 * * * *',$cron$select app.ct_request_sync('ethos-sync','{"mode":"changed","part":"trips"}'::jsonb)$cron$);
select cron.schedule('ct-erp-invoices','10,40 * * * *',$cron$select app.ct_request_sync('ethos-sync','{"mode":"changed","part":"invoices"}'::jsonb)$cron$);
select cron.schedule('ct-erp-order-detail','16,46 * * * *',$cron$select app.ct_request_sync('ethos-sync','{"mode":"detail","part":"orders","limit":40}'::jsonb)$cron$);
select cron.schedule('ct-erp-note-detail','19,49 * * * *',$cron$select app.ct_request_sync('ethos-sync','{"mode":"detail","part":"notes","limit":40}'::jsonb)$cron$);
select cron.schedule('ct-erp-trip-detail','22,52 * * * *',$cron$select app.ct_request_sync('ethos-sync','{"mode":"detail","part":"trips","limit":40}'::jsonb)$cron$);
select cron.schedule('ct-erp-invoice-detail','25 * * * *',$cron$select app.ct_request_sync('ethos-sync','{"mode":"detail","part":"invoices","limit":30}'::jsonb)$cron$);
