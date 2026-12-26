-- Tracking UI and narrow, base-scoped operations.
create function public.ct_file_signals(p_base text) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare r jsonb;
begin
 if not app.base_ok(p_base) or not ((app.ct_sees('allocation') and app.has_perm('allocation.edit')) or
   (app.ct_sees('alerts') and app.has_perm('job_control'))) or not exists(select 1 from public.profiles where id=auth.uid() and active and not must_change_password)
 then raise exception 'File selection access required';end if;
 with files as materialized (select * from app.ct_open_job_files()),
 history as (
  select a.job_file ref,a.truck_id truck,c.name cargo,null::text invoice,null::text invoice_text from public.allocation_trucks a
   join public.allocation_jobs j on a.job_id=j.id join public.cargo_types c on c.id=j.cargo_type_id
   where a.base_id=p_base and a.job_file is not null and a.status='active'
  union all
  select d.so_name,t.id,null,null,null from public.ethos_delivery_notes d join public.trucks t on t.id=d.truck_id
   where t.base_id=p_base and d.docstatus=1 and not coalesce(d.is_return,false) and d.source_system='ethos-apft'
  union all
  select coalesce(l.so_name,d.so_name,i.so_name),t.id,null,i.name,concat_ws(' ',i.bl_number,to_jsonb(i)->>'description',to_jsonb(l)->>'description') from public.ethos_sales_invoices i
   left join public.ethos_invoice_items l on l.invoice_name=i.name
   left join public.ethos_delivery_notes d on d.name=l.dn_name and d.docstatus=1
   left join public.trucks t on t.id=coalesce(l.truck_id,d.truck_id) and t.base_id=p_base
   where i.docstatus=1 and not coalesce(i.is_return,false) and i.source_system='ethos-apft' and i.company in (select company from public.ct_erp_companies where enabled)
 )
 select jsonb_object_agg(q.name,q.signal) into r from (select o.name,jsonb_build_object('text',concat_ws(' ',o.description,o.job_location,o.vessel_name,
   (select string_agg(concat_ws(' ',s.item_name,s.route),' ') from public.ethos_so_items s where s.so_name=o.name)),
   'invoiceText',string_agg(distinct h.invoice_text,' '),'cargo',array_remove(array_agg(distinct h.cargo),null),'invoices',array_remove(array_agg(distinct h.invoice),null),
   'trucks',array_remove(array_agg(distinct h.truck),null)) signal
 from files o left join history h on h.ref=o.name group by o.name,o.description,o.job_location,o.vessel_name) q;
 return coalesce(r,'{}');
end $$;
create or replace function public.ct_track_action(p jsonb) returns void language plpgsql security definer set search_path='' as $$
declare op text:=p->>'op'; k uuid:=(p->>'truck')::uuid; obj uuid:=nullif(p->>'id','')::uuid;
 b text; actor text; note text:=left(nullif(trim(p->>'note'),''),500); deadline timestamptz:=nullif(p->>'due','')::timestamptz;
 f app.ct_followup; w app.ct_watch; ts timestamptz:=nullif(p->>'at','')::timestamptz; file_ text; cid uuid; site_ bigint;
 line_ public.allocation_trucks; dept text:=left(nullif(trim(p->>'department'),''),80);
begin
 select full_name into actor from public.profiles where id=auth.uid() and active and not must_change_password;
 if actor is null or not (app.has_perm('job_control') or app.has_perm('shift.reopen') or app.has_perm('users')) then raise exception 'Tracking work permission required'; end if;
 if note is null then raise exception 'Record the reason or evidence'; end if;
 if op='permit' then
  select base_id into b from public.trucks where id=k and active;
  if not found or not app.base_ok(b) or not app.ct_sees('alerts') or not (app.has_perm('users') or app.has_perm('shift.reopen'))
    or deadline is null or deadline<=now() then raise exception 'Supervisor, truck and future expiry required';end if;
  perform pg_advisory_xact_lock(hashtextextended('permit'||k,0));
  if exists(select 1 from app.ct_permits where truck=k and expires>now()) then raise exception 'Truck already has a live approval';end if;
  insert into app.ct_permits(truck,base,purpose,expires,reason,manager) values(k,b,p->>'purpose',deadline,note,auth.uid()) returning id into obj;
 elsif op='policy' then
  if not app.ct_sees('alerts') or not app.has_perm('users') then raise exception 'Administrator required';end if;
  update app.ct_policy set detect=(p->>'detect')::numeric,alert=(p->>'alert')::numeric,escalate=(p->>'escalate')::numeric,
    management=(p->>'management')::numeric,speed=(p->>'speed')::int,road_min=(p->>'road_min')::int,
    port_min=(p->>'port_min')::int,border_min=(p->>'border_min')::int,dispatch_min=(p->>'dispatch_min')::int;
  obj:=auth.uid();
 elsif op='activity' then
  update app.ct_watch set activity=p->>'activity' where id=obj and app.base_ok(base) and app.ct_sees('delays') and p->>'activity' in ('Loading','Offloading','Both');
  if not found then raise exception 'Choose a visit and activity';end if;
 elsif op='confirm' then
  select * into line_ from public.allocation_trucks where id=obj and app.base_ok(base_id);
  if not found or not app.ct_sees('alerts') or not app.has_perm('job_control') or not app.write_date_ok(line_.date) then raise exception 'Current tracking assignment required';end if;
  perform pg_advisory_xact_lock(hashtextextended('allocation'||line_.base_id||line_.date::text||line_.slot,0));
  file_:=p->>'file';
  if not exists(select 1 from public.ethos_sync_log where ok and mode='headers:orders' and at>now()-interval '45 min') then raise exception 'Wait for a fresh Ethos sync';end if;
  if exists(select 1 from public.shift_reports sh where sh.date=line_.date and sh.base_id=line_.base_id and (line_.slot='day' or sh.shift=line_.slot) and sh.closed_at is not null) then raise exception 'Shift already closed';end if;
  update public.allocation_trucks a set job_file=file_,job_file_state=null,updated_at=now()
   from public.allocation_jobs j,app.ct_open_job_files() o where a.id=obj and a.job_id=j.id and a.truck_id=k and a.base_id=line_.base_id
   and a.date=line_.date and a.slot=line_.slot and a.status='active' and a.finished_at is null and a.job_file is null
   and a.updated_at is not distinct from (p->>'seen')::timestamptz and j.cargo_type_id=(p->>'cargo')::uuid and o.name=file_
   and (j.ethos_customer is not null or j.ethos_consignee is not null) and (j.ethos_customer is null or o.customer=j.ethos_customer)
   and (j.ethos_consignee is null or app.normalize_name(j.ethos_consignee)=app.normalize_name(o.consignee));
  if not found then raise exception 'Check the allocation, cargo and customer. Refresh before confirming.';end if;
  update public.allocation_saves set saved_by=auth.uid(),saved_by_name=actor,saved_at=clock_timestamp()
    where base_id=line_.base_id and date=line_.date and slot=line_.slot;
  if not found then raise exception 'Dispatch must save this allocation first';end if;
  insert into public.allocation_changes(date,base_id,job_id,allocation_truck_id,kind,detail,reason,created_by,by_name)
    values(line_.date,line_.base_id,line_.job_id,obj,'job_file_changed','Tracking confirmed '||file_,note,auth.uid(),actor);
 elsif op='terms' then
  if (p->>'hours')::numeric not between 0 and 240 or (p->>'warning')::numeric not between 0 and (p->>'hours')::numeric then raise exception 'Warning must fall within free time';end if;
  if not app.has_perm('users') or not app.ct_sees('delays') or nullif(p->>'hours','') is null then raise exception 'Administrator required'; end if;
  cid:=(p->>'client')::uuid;site_:=(p->>'site')::bigint;
  if not exists(select 1 from public.clients where id=cid and active) or not exists(select 1 from public.gps_geofences where wialon_id=site_ and site_type='customer') then raise exception 'Choose an active customer and customer site';end if;
  perform pg_advisory_xact_lock(site_);
  if exists(select 1 from public.client_geofences where wialon_geofence_id=site_ and client_id<>cid) then raise exception 'This zone already belongs to another customer. Review the mapping first';end if;
  update public.client_geofences set free_hours=(p->>'hours')::numeric where wialon_geofence_id=site_ and client_id=cid;
  if not found then insert into public.client_geofences(client_id,wialon_geofence_id,created_by,role,free_hours) values(cid,site_,auth.uid(),'site',(p->>'hours')::numeric);end if;
  insert into app.ct_terms values(cid,p->>'stop') on conflict(client) do update set stop_rule=excluded.stop_rule;
  insert into app.ct_contract values(site_,coalesce((p->>'warning')::numeric,greatest((p->>'hours')::numeric-4,(p->>'hours')::numeric*.75)))
   on conflict(site) do update set warning=excluded.warning;
  obj:=cid;
 elsif op='gate' then
  select base_id into b from public.trucks where id=k and active;
  if not found or not app.base_ok(b) or not app.ct_sees('delays') or ts is null or ts>now() then raise exception 'Check truck, base and gate time'; end if;
  site_:=(p->>'site')::bigint;
  if exists(select 1 from app.ct_watch where truck=k and (departed is null or departed>=ts)) then raise exception 'Existing visit overlaps. Record queue evidence against that visit instead';end if;
  insert into app.ct_watch(truck,base,site,place,arrived,evidence,verified_at)
   select k,b,site_,name,ts,'Verified gate / queue',now() from public.gps_geofences where wialon_id=site_ and site_type='customer' returning id into obj;
  if obj is null then raise exception 'Select a customer site';end if;
 elsif op in ('queue','offload','paperwork','exit') then
  select * into w from app.ct_watch where id=obj for update;
  if not found or not app.base_ok(w.base) or not app.ct_sees('delays') then raise exception 'Visit unavailable'; end if;
  if ts is null or ts>now() or (op='queue' and ts>w.arrived) or (op<>'queue' and ts<w.arrived)
   or ts>coalesce(w.departed,'infinity') or (op='exit' and ts<greatest(w.paperwork,w.offload,w.last_inside)) then raise exception 'Check actual event time in EAT';end if;
  update app.ct_watch set arrived=case when op='queue' then ts else arrived end,
   evidence=case when op='queue' then 'Verified gate / queue' else evidence end,
   offload=case when op='offload' then ts else offload end,
   paperwork=case when op='paperwork' then ts else paperwork end,
   departed=case when op='exit' then ts else departed end,verified_at=now() where id=obj;
  if op='queue' then update app.ct_followup set due=ts+w.free_hours*interval '1 hour' where visit_id=obj and closed is null;end if;
 else
  if not app.ct_sees('alerts') then raise exception 'Alerts access required';end if;
  if op in ('route','temporary') then
   select base_id into b from public.trucks where id=k and active;
   if not found or not app.base_ok(b) or deadline is null or deadline<=now() then raise exception 'Choose a truck and a future deadline'; end if;
   if op='temporary' then
    if not (app.has_perm('shift.reopen') or app.has_perm('users')) then raise exception 'Supervisor approval required'; end if;
    select id,base_id into cid,b from public.allocation_trucks where truck_id=k and id=(p->>'allocation')::uuid and app.base_ok(base_id) and status='active' and finished_at is null and job_file is null;
    if not found or nullif(trim(p->>'owner'),'') is null then raise exception 'Choose an active allocation without a file and name its owner';end if;
    if exists(select 1 from app.ct_followup where allocation=cid and kind='Temporary job' and closed is null) then raise exception 'There is already a temporary approval for this job';end if;
    insert into app.ct_followup(truck,base,kind,allocation,owner_name,due,approved_by,approved_at,file_due,detail)
    values(k,b,'Temporary job',cid,left(p->>'owner',100),deadline,auth.uid(),now(),deadline,note) returning id into obj;
   else
    if coalesce(trim(p->>'destination'),'')='' then raise exception 'Enter destination';end if;
    if p?'path' and (jsonb_array_length(p->'path') not between 2 and 50 or coalesce((p->>'radius')::numeric,0) not between 0.1 and 500
     or exists(select 1 from jsonb_array_elements(p->'path') n where coalesce(abs((n->>0)::float8),100)>90 or coalesce(abs((n->>1)::float8),200)>180)) then raise exception 'Check route coordinates and radius';end if;
    insert into app.ct_followup(truck,base,kind,owner_name,due,detail,destination,eta,route_path,corridor_km)
    values(k,b,'Route check',actor,deadline,note,left(p->>'destination',150),deadline,p->'path',nullif(p->>'radius','')::numeric) returning id into obj;
   end if;
  else
   select * into f from app.ct_followup where id=obj and closed is null for update;
   if not found or not app.base_ok(f.base) then raise exception 'Open case unavailable';end if;
   if f.updated is distinct from (p->>'seen')::timestamptz then raise exception 'Case changed. Refresh before updating';end if;
   if op in ('contact','escalate','ack') then
    update app.ct_followup set owner_name=case when op='ack' then actor else coalesce(owner_name,actor) end,
     acknowledged=coalesce(acknowledged,now()),handed=case when op='ack' then false else handed end,
     department=coalesce(dept,department),detail=note,updated=clock_timestamp(),
     priority=case when op='escalate' then 4 else priority end,
     escalated=case when op='escalate' then coalesce(escalated,now()) else escalated end,
     management_at=case when op='escalate' then coalesce(management_at,now()) else management_at end where id=obj;
   elsif op='close' then
    if f.kind='Customer delay' and exists(select 1 from app.ct_watch where id=f.visit_id and departed is null and case stop_rule when 'offload' then offload when 'paperwork' then paperwork end is null) then raise exception 'Record release evidence or schedule the next check';end if;
    if f.kind='Temporary job' then
     select a.job_file into file_ from public.allocation_trucks a join public.ethos_sales_orders o on o.name=a.job_file and o.docstatus=1 and o.status<>'Cancelled' where a.id=f.allocation;
     if file_ is null then raise exception 'Attach a valid Ethos job file before closing this approval';end if;
    end if;
    update app.ct_followup set closed=now(),owner_name=coalesce(owner_name,actor),detail=note,updated=clock_timestamp(),resolved_file=file_ where id=obj;
   elsif op in ('take','handover') then
    if deadline is null or deadline<=now() or (op='handover' and nullif(trim(p->>'owner'),'') is null) then raise exception 'Enter the next owner and future check time';end if;
    update app.ct_followup set owner_name=case when op='take' then actor else left(p->>'owner',100) end,
     department=coalesce(dept,department),acknowledged=case when op='take' then coalesce(acknowledged,now()) else acknowledged end,due=deadline,detail=note,updated=clock_timestamp(),handed=op='handover' where id=obj;
   else raise exception 'Unknown case update'; end if;
  end if;
 end if;
 insert into app.ct_journal(object_id,kind,actor,note,details) values(obj,op,auth.uid(),note,p-'note');
end $$;

create or replace function public.ct_tracking_desk() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare cases boolean:=app.ct_sees('alerts'); delays boolean:=app.ct_sees('delays'); admin_ boolean:=app.has_perm('users');
begin
 if not (cases or delays) or not exists(select 1 from public.profiles where id=auth.uid() and active and not must_change_password) then raise exception 'Tracking access required';end if;
 return jsonb_build_object('work',app.has_perm('job_control') or app.has_perm('shift.reopen') or admin_,
  'approve',app.has_perm('shift.reopen') or admin_,'admin',admin_,
  'policy',case when cases then (select to_jsonb(r) from app.ct_policy r) end,
  'permits',case when cases then (select jsonb_agg((to_jsonb(r)-'manager')||jsonb_build_object('by',p.full_name)) from app.ct_permits r left join public.profiles p on p.id=r.manager where app.base_ok(r.base) and r.expires>now()-interval '7 days') end,
  'pending',case when cases and app.has_perm('job_control') then (select jsonb_agg(jsonb_build_object('id',a.id,'base',a.base_id,'truck',a.truck_id,'seen',a.updated_at,'cargo_type_id',j.cargo_type_id,'ethos_customer',j.ethos_customer,'ethos_consignee',j.ethos_consignee,'date',a.date))
   from public.allocation_trucks a join public.allocation_jobs j on j.id=a.job_id where a.status='active' and a.finished_at is null and a.job_file is null and app.base_ok(a.base_id) and app.write_date_ok(a.date)) end,
  'cases',case when cases then (select jsonb_agg((to_jsonb(f)-'approved_by')||jsonb_build_object('manager',p.full_name,'history',
    (select string_agg(concat_ws(' ',to_char(j.at at time zone 'Africa/Nairobi','DD Mon HH24:MI'),a.full_name,j.kind,j.note),' • ' order by j.at) from app.ct_journal j left join public.profiles a on a.id=j.actor where j.object_id=f.id)) order by f.closed nulls first,f.due)
    from app.ct_followup f left join public.profiles p on p.id=f.approved_by where app.base_ok(f.base) and (f.closed is null or f.closed>=now()-interval '7 days')) end,
  'moves',case when cases then (select jsonb_agg(to_jsonb(m) order by started desc) from app.ct_movements m where app.base_ok(m.base) and started>=now()-interval '7 days') end,
  'visits',case when delays then (select jsonb_agg(to_jsonb(w)||jsonb_build_object('history',
    (select string_agg(concat_ws(' ',a.full_name,j.kind,j.note),' • ' order by j.at) from app.ct_journal j left join public.profiles a on a.id=j.actor where j.object_id=w.id)) order by w.arrived desc)
    from app.ct_watch w where app.base_ok(w.base) and (w.departed is null or w.departed>=now()-interval '90 days')) end,
  'clients',case when delays and admin_ then (select jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'stop',coalesce(t.stop_rule,'exit'))) from public.clients c left join app.ct_terms t on t.client=c.id where active) end);
end $$;
revoke execute on function public.ct_tracking_desk(),public.ct_track_action(jsonb) from public,anon;
grant execute on function public.ct_tracking_desk(),public.ct_track_action(jsonb) to authenticated;


-- EAT calendar day. Split waiting time and GPS downtime at midnight.
-- Attribute assignments and missed checks using the journal, not today's owner.
create function public.ct_tracking_report(p_base text,p_day date) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare lo timestamptz:=app.ct_shift_start(p_day,'day'); hi timestamptz:=least(now(),lo+interval '1 day'); result jsonb;
begin
 if not app.ct_sees('reports') or not app.ct_sees('alerts') or not app.base_ok(p_base) or not app.can_read_date(p_day)
  or p_day is null or lo>=hi or not exists(select 1 from public.profiles where id=auth.uid() and active and not must_change_password)
  then raise exception 'Choose an accessible reporting day and base';end if;
 with moves as (
  select m.*,coalesce(m.file_created,(select min(o.created_at) from app.ct_followup x join public.ethos_sales_orders o on o.name=x.resolved_file where x.move_id=m.id and x.closed<=hi)) created
   from app.ct_movements m where base=p_base and started>=lo and started<hi and (stage is null or stage>0)
 ), visits as (
  select w.*,case stop_rule when 'offload' then offload when 'paperwork' then paperwork else departed end finish
   from app.ct_watch w where base=p_base and app.ct_sees('delays') and arrived<hi and (departed is null or departed>=lo)
 ), totals as (
  select coalesce(customer,place,'Unmapped') customer_name,count(*) visits,
   round(avg(extract(epoch from least(finish,hi)-greatest(lo,arrived))/3600),2) avg_hours,
   sum(case when free_hours is not null then greatest(0,extract(epoch from least(finish,hi)-greatest(lo,arrived+free_hours*interval '1 hour'))/3600) end) excess,
   count(*) filter(where free_hours is null) unmapped
  from visits where (finish is null or finish>lo) and (departed is null or finish is not null or departed>=hi)
  group by 1
 ), cases as (
  select * from app.ct_followup where base=p_base and opened<hi and (closed is null or closed>=lo)
 ), events as (
  select f.id,f.opened,f.acknowledged,f.closed,f.priority,f.due,f.escalated,j.kind,j.at,j.note,
   case when j.kind in ('handover','temporary') then j.details->>'owner' when j.kind in ('Missed follow-up','Shift handover') then j.note else p.full_name end person
   from cases f join app.ct_journal j on j.object_id=f.id left join public.profiles p on p.id=j.actor where j.at<hi
 ), ownership as (
  select distinct on(id) id,person,at from events where kind in ('handover','take','ack','temporary','contact','close','escalate','route')
  order by id,case when kind in ('contact','close','escalate') then 1 else 0 end,at desc
 ), staff as (
  select coalesce(o.person,'Unassigned') officer,count(*) assigned,
   round(avg(extract(epoch from f.acknowledged-f.opened)/60) filter(where f.acknowledged<=hi),1) ack_min,
   round(avg(extract(epoch from f.closed-f.opened)/60) filter(where f.closed<=hi),1) close_min,
   count(*) filter(where (f.closed is null or f.closed>hi) and exists(select 1 from events e where e.id=f.id and e.kind in ('handover','Shift handover') and e.at>=coalesce(o.at,'-infinity'))) handovers,
   count(*) filter(where f.escalated<hi and f.due<hi and (f.closed is null or f.closed>hi)) overdue
  from cases f left join ownership o on o.id=f.id group by 1
 ), missed as (
  select coalesce(person,'Unassigned') officer,count(*) checks from events where kind='Missed follow-up' and at>=lo group by 1
 )
 select jsonb_build_object('daily',(select jsonb_build_object(
  'Moving trucks',count(distinct truck),'Departures',count(*),
  'Authorised',count(*) filter(where finding in ('Covered','Authorised','Approved temporary file') or permit is not null),
  'Unauthorised (both missing)',count(*) filter(where finding='Unauthorised movement'),
  'Missing allocations',count(*) filter(where allocation is null and permit is null and finding<>'Overlapping assignments'),
  'Missing files',count(*) filter(where file is null and permit is null and finding<>'Overlapping assignments'),
  'Confirmed before file creation',count(*) filter(where started<created),
  'Open at cutoff',(select count(*) from cases where closed is null or closed>=hi),
  'Road stops',(select count(*) from cases where kind='Unexplained stop' and opened>=lo),
  'GPS outage hours',(select round(coalesce(sum(extract(epoch from least(ends,hi)-greatest(starts,lo))/3600),0),2) from app.ct_gaps where base=p_base and starts<hi and (ends is null or ends>lo)),
  'Excess hours for review',(select round(sum(excess),2) from totals)
 ) from moves),'customers',(select jsonb_agg(jsonb_build_array(customer_name,visits,avg_hours,round(excess,2),round(excess/24,2),unmapped) order by excess desc nulls last) from totals),
 'officers',(select jsonb_agg(jsonb_build_array(officer,coalesce(assigned,0),ack_min,close_min,coalesce(checks,0),coalesce(overdue,0),coalesce(handovers,0)) order by officer) from staff full join missed using(officer)))
 into result;
 return result;
end $$;
revoke execute on function public.ct_tracking_report(text,date),public.ct_file_signals(text) from public,anon;
grant execute on function public.ct_tracking_report(text,date),public.ct_file_signals(text) to authenticated;
notify pgrst,'reload schema';
