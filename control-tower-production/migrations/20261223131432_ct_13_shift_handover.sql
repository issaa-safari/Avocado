-- Additive production migration, preserving all existing allocations and trip history.
alter table public.trip_lines add column if not exists activity_kind text not null default 'primary' check(activity_kind in ('primary','secondary'));
alter table public.trip_lines add column if not exists activity_ethos_customer text;
alter table public.trip_lines add column if not exists activity_customer_name text;
alter table public.trip_lines add column if not exists activity_ethos_consignee text;
alter table public.trip_lines add column if not exists activity_job_file text;
alter table public.trip_lines add column if not exists activity_file_state text;
alter table public.trip_lines add column if not exists activity_route text;
create table if not exists public.ct_shift_handover (
 date date not null, base_id text not null references public.bases(id), shift text not null,
 truck_id uuid not null references public.trucks(id), allocation_truck_id uuid references public.allocation_trucks(id),
 state text not null check(state in ('available','on_road','at_customer','waiting_fuel','loading','offloading','waiting_job','breakdown','standby')),
 remarks text, status_since timestamptz not null default now(), reported_at timestamptz not null default now(), reported_by uuid,
 primary key(date,base_id,shift,truck_id)
);
alter table public.ct_shift_handover enable row level security;
revoke all on public.ct_shift_handover from anon,authenticated;
create index if not exists ct_handover_base_truck_date on public.ct_shift_handover(base_id,truck_id,date desc);
create or replace function app.ct_shift_start(d date,s text) returns timestamptz language sql immutable set search_path='' as $$
 select (d + case s when '1st' then time '06:00' when '2nd' then time '15:30' when '3rd' then time '23:00' else time '00:00' end) at time zone 'Africa/Nairobi'
$$;
create or replace function app.ct_shift_end(d date,s text) returns timestamptz language sql immutable set search_path='' as $$
 select ((d + case when s in ('3rd','Day') then 1 else 0 end) + case s when '1st' then time '15:00' when '2nd' then time '23:00' when '3rd' then time '05:30' else time '00:00' end) at time zone 'Africa/Nairobi'
$$;
create or replace function app.ct_handover_carry(d date,b text,s text) returns setof public.ct_shift_handover
language sql stable security definer set search_path='' as $$
 select h.* from (
  select distinct on (h.truck_id) h.* from public.ct_shift_handover h
  join public.shift_reports r on r.date=h.date and r.base_id=h.base_id and r.shift=h.shift and r.closed_at is not null
  where h.base_id=b and app.shift_key(h.date,h.shift)<app.shift_key(d,s)
  order by h.truck_id,app.shift_key(h.date,h.shift) desc
 ) h where h.state<>'available'
 and not exists(select 1 from public.allocation_trucks a where a.truck_id=h.truck_id and a.date=d and a.base_id<>b and a.status='active')
$$;
revoke all on function app.ct_handover_carry(date,text,text) from public,anon,authenticated;

create or replace function app.ct_shift_expected(d date,b text,s text) returns table(truck_id uuid, allocation_truck_id uuid)
language sql stable security definer set search_path='' as $$
 with previous as (
  select distinct on(h.truck_id) h.truck_id,h.state from public.ct_shift_handover h
  join public.shift_reports r on r.date=h.date and r.base_id=h.base_id and r.shift=h.shift and r.closed_at is not null
  where h.date=d and h.base_id=b and app.shift_key(h.date,h.shift)<app.shift_key(d,s)
  order by h.truck_id,app.shift_key(h.date,h.shift) desc
 ), allocated as (
  select a.truck_id,a.id from public.allocation_trucks a join public.allocation_jobs j on j.id=a.job_id
  left join public.statuses st on st.id=j.status_id
  where a.date=d and a.base_id=b and a.status='active' and coalesce(st.name,'') not in ('Cancelled','Replaced')
  and a.slot=app.effective_slot(d,b,s)
  and (a.slot=s or not exists(select 1 from previous p where p.truck_id=a.truck_id and p.state='available'))
 ), combined as (
  select a.truck_id,a.id,0 as priority from allocated a
  union all select h.truck_id,h.allocation_truck_id,1 from app.ct_handover_carry(d,b,s) h
  union all select t.truck_id,t.allocation_truck_id,2 from public.trip_lines t
    where t.base_id=b and ((t.date=d and t.shift=s) or (t.on_road and app.shift_key(t.started_date,t.started_shift)<app.shift_key(d,s)))
  union all select h.truck_id,h.allocation_truck_id,3 from public.ct_shift_handover h where h.date=d and h.base_id=b and h.shift=s
 )
 select distinct on(c.truck_id) c.truck_id,c.id from combined c order by c.truck_id,c.priority
$$;
revoke all on function app.ct_shift_expected(date,text,text) from public,anon,authenticated;

create or replace function public.ct_handover_context(p_base text,p_date date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
 if not app.base_ok(p_base) or not app.can_read_date(p_date) then raise exception 'Not authorized'; end if;
 if not app.base_has_shifts(p_base) then return jsonb_build_object('current','[]'::jsonb,'carry','[]'::jsonb,'expected','[]'::jsonb); end if;
 select jsonb_build_object(
  'current',coalesce((select jsonb_agg(to_jsonb(h)-'reported_by') from public.ct_shift_handover h where h.date=p_date and h.base_id=p_base),'[]'::jsonb),
  'carry',coalesce((select jsonb_agg((to_jsonb(h)-'reported_by')||jsonb_build_object('target_shift',s)) from unnest(array['1st','2nd','3rd']) s cross join lateral app.ct_handover_carry(p_date,p_base,s) h),'[]'::jsonb),
  'expected',coalesce((select jsonb_agg(jsonb_build_object('shift',s,'truck_id',e.truck_id,'allocation_truck_id',e.allocation_truck_id,'job',to_jsonb(j),'allocation',to_jsonb(a))) from unnest(array['1st','2nd','3rd']) s cross join lateral app.ct_shift_expected(p_date,p_base,s) e left join public.allocation_trucks a on a.id=e.allocation_truck_id left join public.allocation_jobs j on j.id=a.job_id),'[]'::jsonb)
 ) into result; return result;
end $$;
revoke all on function public.ct_handover_context(text,date) from public,anon,authenticated;
grant execute on function public.ct_handover_context(text,date) to authenticated;

-- Only dispatchers authorized to enter reports at the selected base may use the file catalogue.
create or replace function public.ct_shift_activity_choices(p_base text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if not app.base_ok(p_base) or not app.has_perm('shift.enter') then raise exception 'Not authorized'; end if;
 return jsonb_build_object(
 'customers',coalesce((select jsonb_agg(jsonb_build_object('id',c.name,'name',coalesce(nullif(c.customer_name,''),c.name)) order by coalesce(c.customer_name,c.name)) from public.ethos_customers c where c.source_system='ethos-apft' and not coalesce(c.disabled,false)),'[]'::jsonb),
 'consignees',coalesce((select jsonb_agg(jsonb_build_object('id',q.id,'name',q.name) order by q.name) from app.ct_consignee_choices() q),'[]'::jsonb),
 'files',coalesce((select jsonb_agg(jsonb_build_object('name',o.name,'customerId',o.customer,'customerName',o.customer_name,'consigneeId',app.normalize_name(o.consignee),'consignee',o.consignee,'location',o.job_location,'bl',o.bl_number) order by o.name desc) from app.ct_open_job_files() o),'[]'::jsonb)
 );
end $$;
revoke all on function public.ct_shift_activity_choices(text) from public,anon,authenticated;
grant execute on function public.ct_shift_activity_choices(text) to authenticated;

create or replace function public.ct_save_trip_lines_v3(p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare d date:=(p->>'date')::date; b text:=p->>'base_id'; s text:=p->>'shift'; k uuid:=(p->>'truck_id')::uuid;
 h text:=nullif(p->>'handover_state',''); note text:=nullif(trim(p->>'handover_remarks'),'');
 a uuid; r jsonb; l jsonb; i int:=0; lid uuid; cust text; con text; f text; fs text; cname text; old_line public.trip_lines%rowtype;
begin
 if auth.uid() is null or not app.can_write_shift(b,d) or not app.shift_ok(b,s) or d>app.today() then raise exception 'Shift entry is not authorized'; end if;
 if app.base_has_shifts(b) then
  if s not in ('1st','2nd','3rd') or now()<app.ct_shift_start(d,s) then raise exception 'This shift has not started (East Africa Time)'; end if;
  if h is null or h not in ('available','on_road','at_customer','waiting_fuel','loading','offloading','waiting_job','breakdown','standby') then raise exception 'Choose the truck status at handover'; end if;
  perform pg_advisory_xact_lock(hashtextextended(b||d::text||s,0));
  select e.allocation_truck_id into a from app.ct_shift_expected(d,b,s) e where e.truck_id=k;
 end if;
 if jsonb_typeof(p->'lines') is distinct from 'array' then raise exception 'Invalid report lines'; end if;
 -- Do not erase a previously confirmed arrived trip or lose prior metadata on a stale client.
 if exists(select 1 from public.trip_lines t where t.date=d and t.base_id=b and t.shift=s and t.truck_id=k and t.arrived_at is not null
 and not exists(select 1 from jsonb_array_elements(p->'lines') x where x->>'id'=t.id::text)) then raise exception 'Retain the recorded arrival; reload before saving'; end if;
 for l in select value from jsonb_array_elements(p->'lines') loop
  if coalesce(l->>'activity_kind','primary') not in ('primary','secondary') then raise exception 'Invalid activity type'; end if;
  if l->>'activity_kind'='secondary' then
   if coalesce((l->>'on_road')::boolean,false) or nullif(l->>'nil_reason','') is not null or coalesce((l->>'trips')::numeric,0)<=0 then raise exception 'Secondary work must be a completed trip'; end if;
   cust:=nullif(l->>'activity_ethos_customer',''); con:=app.normalize_name(l->>'activity_ethos_consignee'); f:=nullif(l->>'activity_job_file','');
   if cust is null and con is null then raise exception 'Choose the secondary client or consignee'; end if;
   if f is null then raise exception 'Choose a matching job file or No job file created'; end if;
   select * into old_line from public.trip_lines t where t.id=nullif(l->>'id','')::uuid and t.date=d and t.base_id=b and t.shift=s and t.truck_id=k;
   if not (found and old_line.activity_kind='secondary' and old_line.activity_ethos_customer is not distinct from cust and old_line.activity_ethos_consignee is not distinct from con and coalesce(old_line.activity_job_file,case old_line.activity_file_state when 'none_yet' then '__NO_FILE__' else '__NOT_SURE__' end)=f) then
    if cust is not null and not exists(select 1 from public.ethos_customers c where c.source_system='ethos-apft' and c.name=cust and not coalesce(c.disabled,false)) then raise exception 'Unknown Ethos customer'; end if;
    if con is not null and not exists(select 1 from app.ct_consignee_choices() c where c.id=con) then raise exception 'Unknown Ethos consignee'; end if;
    if f not in ('__NO_FILE__','__NOT_SURE__') and not exists(select 1 from app.ct_open_job_files() o where o.name=f and (cust is null or o.customer=cust) and (con is null or app.normalize_name(o.consignee)=con)) then raise exception 'Secondary job file does not match the selected party'; end if;
   end if;
  end if;
 end loop;
 r:=public.save_trip_lines(p); if not coalesce((r->>'ok')::boolean,false) then return r; end if;
 for l in select value from jsonb_array_elements(p->'lines') loop
  lid:=(r->'line_ids'->>i)::uuid; i:=i+1;
  if l->>'activity_kind'='secondary' then
   cust:=nullif(l->>'activity_ethos_customer',''); con:=app.normalize_name(l->>'activity_ethos_consignee'); f:=l->>'activity_job_file';
   select coalesce(nullif(c.customer_name,''),c.name) into cname from public.ethos_customers c where c.source_system='ethos-apft' and c.name=cust limit 1;
   fs:=case f when '__NO_FILE__' then 'none_yet' when '__NOT_SURE__' then 'not_sure' else 'linked' end;
   update public.trip_lines t set activity_kind='secondary',activity_ethos_customer=cust,activity_customer_name=cname,activity_ethos_consignee=con,activity_job_file=case when f in ('__NO_FILE__','__NOT_SURE__') then null else f end,activity_file_state=fs,activity_route=left(nullif(trim(l->>'activity_route'),''),250),allocation_truck_id=coalesce(a,t.allocation_truck_id) where t.id=lid;
  else
   update public.trip_lines t set activity_kind='primary',activity_ethos_customer=null,activity_customer_name=null,activity_ethos_consignee=null,activity_job_file=null,activity_file_state=null,activity_route=null,allocation_truck_id=case when t.arrived_at is not null then t.allocation_truck_id else coalesce(a,t.allocation_truck_id) end where t.id=lid;
  end if;
 end loop;
 if app.base_has_shifts(b) then
  if h='available' and exists(select 1 from public.trip_lines t where t.truck_id=k and t.base_id=b and t.on_road and app.shift_key(t.started_date,t.started_shift)<=app.shift_key(d,s)) then raise exception 'An outstanding trip is still on road. Mark arrival before making the truck available'; end if;
  insert into public.ct_shift_handover(date,base_id,shift,truck_id,allocation_truck_id,state,remarks,status_since,reported_at,reported_by)
  values(d,b,s,k,a,h,note,coalesce((select c.status_since from app.ct_handover_carry(d,b,s) c where c.truck_id=k and c.state=h),now()),now(),auth.uid())
  on conflict(date,base_id,shift,truck_id) do update set allocation_truck_id=excluded.allocation_truck_id,state=excluded.state,remarks=excluded.remarks,
  status_since=case when ct_shift_handover.state=excluded.state then ct_shift_handover.status_since else now() end,reported_at=now(),reported_by=auth.uid();
 end if;
 return r;
end $$;
revoke all on function public.ct_save_trip_lines_v3(jsonb) from public,anon,authenticated;
grant execute on function public.ct_save_trip_lines_v3(jsonb) to authenticated;

create or replace function public.ct_close_shift_v3(p_date date,p_base text,p_shift text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare missing text[];
begin
 if not app.can_close_shift(p_base,p_date) or not app.shift_ok(p_base,p_shift) or p_date>app.today() then raise exception 'Shift closing is not authorized'; end if;
 if not app.base_has_shifts(p_base) then return public.close_shift(p_date,p_base,p_shift); end if;
 if p_shift not in ('1st','2nd','3rd') or now()<app.ct_shift_end(p_date,p_shift) then raise exception 'This shift has not ended (East Africa Time)'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_base||p_date::text||p_shift,0));
 select array_agg(t.plate order by t.plate) into missing from app.ct_shift_expected(p_date,p_base,p_shift) e join public.trucks t on t.id=e.truck_id
 where not exists(select 1 from public.ct_shift_handover h where h.date=p_date and h.base_id=p_base and h.shift=p_shift and h.truck_id=e.truck_id);
 if cardinality(missing)>0 then return jsonb_build_object('ok',false,'error','Save handover status for: '||array_to_string(missing,', ')); end if;
 if not exists(select 1 from public.ct_shift_handover h where h.date=p_date and h.base_id=p_base and h.shift=p_shift) then raise exception 'No truck handover reports'; end if;
 insert into public.shift_reports(date,base_id,shift) values(p_date,p_base,p_shift) on conflict(date,shift,base_id) do nothing;
 update public.shift_reports r set closed_at=now(),closed_by=auth.uid(),closed_by_name=(select p.full_name from public.profiles p where p.id=auth.uid()) where r.date=p_date and r.base_id=p_base and r.shift=p_shift and r.closed_at is null;
 return jsonb_build_object('ok',true);
end $$;
revoke all on function public.ct_close_shift_v3(date,text,text) from public,anon,authenticated;
grant execute on function public.ct_close_shift_v3(date,text,text) to authenticated;

create or replace function public.ct_mark_trip_arrived_v3(p_line uuid,p_date date,p_base text,p_shift text) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
 if app.base_has_shifts(p_base) then
  if p_shift not in ('1st','2nd','3rd') or now()<app.ct_shift_start(p_date,p_shift) then raise exception 'This shift has not started'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_base||p_date::text||p_shift,0));
 end if;
 return public.mark_trip_arrived(p_line,p_date,p_base,p_shift);
end $$;
revoke all on function public.ct_mark_trip_arrived_v3(uuid,date,text,text) from public,anon,authenticated;
grant execute on function public.ct_mark_trip_arrived_v3(uuid,date,text,text) to authenticated;

create or replace function public.ct_work_summary(p_base text,p_date date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb; week_start date:=date_trunc('week',p_date::timestamp)::date;
begin
 if not app.base_ok(p_base) or not app.can_read_date(p_date) then raise exception 'Not authorized'; end if;
 with work as (
  select t.date,t.truck_id,t.trips,t.activity_kind kind,
   case when t.activity_kind='secondary' then coalesce(t.activity_customer_name,t.activity_ethos_customer,'—') else coalesce(j.ethos_customer_name,j.ethos_customer,c.name,'Unassigned') end customer,
   case when t.activity_kind='secondary' then coalesce(t.activity_ethos_consignee,'—') else coalesce(j.ethos_consignee,'—') end consignee,
   case when t.activity_kind='secondary' then coalesce(t.activity_job_file,case t.activity_file_state when 'none_yet' then 'No job file created' else 'Pending' end) else coalesce(a.job_file,case a.job_file_state when 'none_yet' then 'No job file created' else 'Pending' end) end job_file
  from public.trip_lines t left join public.allocation_trucks a on a.id=t.allocation_truck_id left join public.allocation_jobs j on j.id=a.job_id left join public.clients c on c.id=j.client_id
  where t.base_id=p_base and t.date between week_start and p_date and app.can_read_date(t.date) and not t.on_road and t.trips>0
 ), report as (
  select 'day' period,kind,customer,consignee,job_file,sum(trips) trips,count(distinct truck_id) trucks from work where date=p_date group by kind,customer,consignee,job_file
  union all select 'week',kind,customer,consignee,job_file,sum(trips),count(distinct truck_id) from work group by kind,customer,consignee,job_file
 )
 select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(r) order by r.period,r.customer,r.consignee,r.kind,r.job_file) from report r),'[]'::jsonb),'week_start',week_start,'week_complete',app.can_read_date(week_start),
 'daily_trips',coalesce((select sum(trips) from work where date=p_date),0),'weekly_trips',coalesce((select sum(trips) from work),0),'daily_trucks',(select count(distinct truck_id) from work where date=p_date),'weekly_trucks',(select count(distinct truck_id) from work)) into result;
 return result;
end $$;
revoke all on function public.ct_work_summary(text,date) from public,anon,authenticated;
grant execute on function public.ct_work_summary(text,date) to authenticated;
