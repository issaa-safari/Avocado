-- Additive schema and v2 allocation RPC; previous bundle remains compatible.
alter table public.allocation_jobs add column if not exists ethos_customer text;
alter table public.allocation_jobs add column if not exists ethos_customer_name text;
alter table public.allocation_jobs add column if not exists ethos_consignee text;

create or replace function app.ct_open_job_files()
returns setof public.ethos_sales_orders language sql stable set search_path='' as $$
 select o.* from public.ethos_sales_orders o
 join public.ct_erp_companies c on c.company=o.company and c.enabled
 where o.source_system='ethos-apft' and o.docstatus=1 and o.diesel_sale is false
 and coalesce(o.status,'') not in ('Closed','Cancelled','Completed')
 and coalesce(o.delivery_status,'')<>'Fully Delivered' and coalesce(o.per_delivered,0)<100
 and app.job_file_current(o.name)=o.name
$$;
revoke all on function app.ct_open_job_files() from public,anon,authenticated;

-- Include historical consignee spellings from authorized orders plus active ERP master names,
-- while preserving the exact master document key for separately named billing accounts.
create or replace function app.ct_consignee_choices()
returns table(id text,name text) language sql stable set search_path='' as $$
 with candidates as (
 select app.normalize_name(o.consignee) as k,trim(o.consignee) as label,0 as rank
 from public.ethos_sales_orders o join public.ct_erp_companies c on c.company=o.company and c.enabled
 where o.source_system='ethos-apft' and app.normalize_name(o.consignee) is not null
 union all
 select app.normalize_name(c.customer_name),trim(c.customer_name),1
 from public.ethos_customers c where c.source_system='ethos-apft' and not coalesce(c.disabled,false)
 and app.normalize_name(c.customer_name) is not null
 )
 select distinct on (k) k,label from candidates order by k,rank,label
$$;
revoke all on function app.ct_consignee_choices() from public,anon,authenticated;

create or replace function public.ct_dispatch_choices()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare r jsonb;
begin
 perform app.require_job_file_reader();
 select jsonb_build_object(
 'customers',coalesce((select jsonb_agg(jsonb_build_object('id',c.name,'name',coalesce(nullif(c.customer_name,''),c.name),'label',case when c.name is distinct from c.customer_name then coalesce(c.customer_name,c.name)||' · '||c.name else c.name end) order by coalesce(c.customer_name,c.name),c.name) from public.ethos_customers c where c.source_system='ethos-apft' and not coalesce(c.disabled,false)),'[]'::jsonb),
 'consignees',coalesce((select jsonb_agg(jsonb_build_object('id',q.id,'name',q.name) order by q.name) from app.ct_consignee_choices() q),'[]'::jsonb),
 'files',coalesce((select jsonb_agg(jsonb_build_object('name',o.name,'customerId',o.customer,'customerName',o.customer_name,'consigneeId',app.normalize_name(o.consignee),'consignee',o.consignee,'location',o.job_location,'bl',o.bl_number,'status',o.status,'company',o.company,'description',left(o.description,160),'vessel',o.vessel_name,'perDelivered',o.per_delivered) order by o.name desc) from app.ct_open_job_files() o),'[]'::jsonb),
 'customerSyncAt',(select max(c.synced_at) from public.ethos_customers c where c.source_system='ethos-apft')
 ) into r;
 return r;
end $$;
revoke all on function public.ct_dispatch_choices() from public,anon,authenticated;
grant execute on function public.ct_dispatch_choices() to authenticated;

-- Resolve the actual selected operational party, favoring the consignee for delivery reporting.
-- Reuse an exact/verified legacy mapping; add only an ERP-sourced party on saving a genuine allocation.
create or replace function app.ct_resolve_operational_party(p_name text,p_customer text)
returns uuid language plpgsql set search_path='' as $$
declare v uuid; ids uuid[];
begin
 select array_agg(distinct c.id) into ids from public.client_ethos_names m join public.clients c on c.id=m.client_id
 where m.source_system='ethos-apft' and m.kind='owner' and c.active and c.merged_into_id is null
 and app.normalize_name(m.ethos_name)=app.normalize_name(p_name);
 if cardinality(ids)=1 then return ids[1];end if;
 select coalesce(c.merged_into_id,c.id) into v from public.clients c where app.normalize_name(c.name)=app.normalize_name(p_name);
 if v is not null then return v;end if;
 insert into public.clients(name,erp_customer,added_by_staff,created_by) values(p_name,p_customer,true,auth.uid())
 on conflict (app.normalize_name(name)) do nothing returning id into v;
 if v is null then select coalesce(c.merged_into_id,c.id) into v from public.clients c where app.normalize_name(c.name)=app.normalize_name(p_name);end if;
 return v;
end $$;
revoke all on function app.ct_resolve_operational_party(text,text) from public,anon,authenticated;

create or replace function public.ct_save_allocation_plan_v2(p jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare j jsonb;t jsonb;r jsonb; jobs jsonb:='[]'; i int:=0;v_job uuid; a public.allocation_trucks;
 old_job public.allocation_jobs; prior_line public.allocation_trucks; f text;st text;v_client uuid;v_plate text;
 customer_key text;customer_label text;consignee_key text;consignee_label text; same_parties boolean;
begin
 if auth.uid() is null or not app.can_write_allocations(p->>'base_id',(p->>'date')::date) then
  return jsonb_build_object('ok',false,'errors',jsonb_build_array(jsonb_build_object('message','Not authorized for this base and date.')));
 end if;
 begin
 for j in select value from jsonb_array_elements(coalesce(p->'jobs','[]')) loop
  old_job:=null;
  if nullif(j->>'id','') is not null then
   select * into old_job from public.allocation_jobs where id=(j->>'id')::uuid and date=(p->>'date')::date and base_id=p->>'base_id' and slot=coalesce(nullif(p->>'slot',''),'day');
   if not found then raise exception 'Allocation job not found in the selected base, date and slot';end if;
  end if;
  if coalesce((j->>'removed')::boolean,false) then jobs:=jobs||jsonb_build_array(j);continue;end if;
  customer_key:=nullif(trim(j->>'ethos_customer'),''); consignee_key:=app.normalize_name(j->>'ethos_consignee');
  customer_label:=null;consignee_label:=null;v_client:=null;
  same_parties:=old_job.id is not null and old_job.ethos_customer is not distinct from customer_key and app.normalize_name(old_job.ethos_consignee) is not distinct from consignee_key;
  if customer_key is not null then
   select coalesce(nullif(c.customer_name,''),c.name) into customer_label from public.ethos_customers c where c.source_system='ethos-apft' and c.name=customer_key and not coalesce(c.disabled,false);
   if not found then if same_parties and old_job.ethos_customer_name is not null then customer_label:=old_job.ethos_customer_name;else raise exception 'Select an active Ethos client';end if;end if;
  end if;
  if consignee_key is not null then
   select q.name into consignee_label from app.ct_consignee_choices() q where q.id=consignee_key;
   if not found then if same_parties then consignee_label:=old_job.ethos_consignee;else raise exception 'Select a verified Ethos consignee';end if;end if;
  end if;
  if customer_key is null and consignee_key is null then
   -- Preserve existing pre-upgrade allocation jobs. New jobs must identify at least one ERP party.
   if old_job.id is null or old_job.ethos_customer is not null or old_job.ethos_consignee is not null then raise exception 'Select an Ethos client or consignee';end if;
   v_client:=old_job.client_id;
  elsif same_parties and old_job.client_id is not null then v_client:=old_job.client_id;
  else v_client:=app.ct_resolve_operational_party(coalesce(consignee_label,customer_label),case when consignee_key is null then customer_key else null end);
  end if;
  for t in select value from jsonb_array_elements(coalesce(j->'trucks','[]')) loop
   continue when nullif(t->>'truck_id','') is null;
   f:=nullif(trim(t->>'file_choice'),'');
   if f is null then raise exception 'Select an eligible job file or No job file created';end if;
   if f in ('__NO_FILE__','__NOT_SURE__') then continue;end if;
   prior_line:=null;
   if old_job.id is not null then select * into prior_line from public.allocation_trucks where job_id=old_job.id and truck_id=(t->>'truck_id')::uuid and status='active';end if;
   if same_parties and prior_line.id is not null and prior_line.job_file=f then continue;end if;
   if customer_key is null and consignee_key is null then
    if not exists(select 1 from app.ct_open_job_files() o where o.name=f and v_client=any(app.file_owner_clients(o.name))) then raise exception 'Select a matching Ethos client or consignee before choosing another job file';end if;
   elsif not exists(select 1 from app.ct_open_job_files() o where o.name=f and (customer_key is null or o.customer=customer_key) and (consignee_key is null or app.normalize_name(o.consignee)=consignee_key)) then
    raise exception 'Job file % is not open or does not match the selected Ethos client / consignee',f;
   end if;
  end loop;
  jobs:=jobs||jsonb_build_array((j-'details')||jsonb_build_object('client_id',v_client,'ethos_customer',customer_key,'ethos_customer_name',customer_label,'ethos_consignee',consignee_label));
 end loop;
 r:=public.save_allocation_plan(p||jsonb_build_object('jobs',jobs));
 if not coalesce((r->>'ok')::boolean,false) then raise exception using errcode='PZ001',message='Allocation validation failed';end if;
 for j in select value from jsonb_array_elements(jobs) loop
  i:=i+1;v_job:=(r->'job_ids'->>(i-1))::uuid;
  continue when v_job is null or coalesce((j->>'removed')::boolean,false);
  update public.allocation_jobs set ethos_customer=j->>'ethos_customer',ethos_customer_name=j->>'ethos_customer_name',ethos_consignee=j->>'ethos_consignee' where id=v_job and date=(p->>'date')::date and base_id=p->>'base_id';
  for t in select value from jsonb_array_elements(coalesce(j->'trucks','[]')) loop
   continue when nullif(t->>'truck_id','') is null;
   select * into a from public.allocation_trucks where job_id=v_job and truck_id=(t->>'truck_id')::uuid and status='active';
   if not found then raise exception 'Truck allocation missing after save';end if;
   f:=nullif(trim(t->>'file_choice'),'');st:=null;
   if f='__NO_FILE__' then f:=null;st:='none_yet';elsif f='__NOT_SURE__' then f:=null;st:='not_sure';end if;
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
revoke all on function public.ct_save_allocation_plan_v2(jsonb) from public,anon,authenticated;
grant execute on function public.ct_save_allocation_plan_v2(jsonb) to authenticated;

-- Customer catalogue refresh: direct read-only full pull every hour.
select cron.schedule('ct-customers-hourly','11 * * * *', $$select app.ct_request_sync('ethos-sync','{"part":"customers","mode":"backfill","limit":500,"pages":12}'::jsonb);$$);
