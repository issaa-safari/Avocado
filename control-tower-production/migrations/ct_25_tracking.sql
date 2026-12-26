-- Apply once, as a transaction on the independent Control Tower project.
-- No provider writes. All private objects are behind base-checked RPCs.
create table app.ct_movements(
 id uuid primary key default gen_random_uuid(), truck uuid not null, base text,
 started timestamptz not null, observed timestamptz not null default now(),
 last_fix timestamptz, stopped timestamptz, km numeric, location text,
 allocation uuid, file text, finding text not null, unique(truck,started)
);
create index ct_moves_open on app.ct_movements(truck,stopped);
create table app.ct_watch(
 id uuid primary key default gen_random_uuid(), truck uuid not null, base text, site bigint not null,
 place text, client uuid, customer text, free_hours numeric, stop_rule text not null default 'exit',
 arrived timestamptz not null, evidence text not null, last_inside timestamptz, outside_since timestamptz,
 offload timestamptz, paperwork timestamptz, departed timestamptz, verified_at timestamptz,
 unique(truck,site,arrived)
);
create unique index ct_visit_open on app.ct_watch(truck,site) where departed is null;
create table app.ct_terms(client uuid primary key, stop_rule text not null check(stop_rule in ('exit','offload','paperwork')));
create table app.ct_followup(
 id uuid primary key default gen_random_uuid(), truck uuid not null, base text, kind text not null,
 move_id uuid references app.ct_movements, visit_id uuid references app.ct_watch,
 opened timestamptz default now(), owner_name text, due timestamptz, detail text,
 closed timestamptz, updated timestamptz default now(), approved_by uuid,
 approved_at timestamptz, file_due timestamptz, allocation uuid, resolved_file text,
 destination text, eta timestamptz, route_path jsonb, corridor_km numeric,
 route_alert boolean default false, handed boolean default false
);
create unique index ct_temporary_open on app.ct_followup(allocation) where kind='Temporary job' and closed is null;
create index ct_followup_open on app.ct_followup(base,closed);
create table app.ct_journal(
 id bigint generated always as identity primary key, object_id uuid not null,
 kind text, actor uuid, at timestamptz default now(), note text, details jsonb
);
create table app.ct_morning(base text,day date,issued timestamptz default now(),report jsonb,primary key(base,day));
revoke all on app.ct_movements,app.ct_watch,app.ct_terms,app.ct_followup,app.ct_journal,app.ct_morning from public,anon,authenticated;
create function app.ct_km(a float8,b float8,c float8,d float8) returns float8
language sql immutable strict set search_path='' as $$
 select 12742*asin(sqrt(least(1.0,sin(radians(a-c)/2)^2+cos(radians(a))*cos(radians(c))*sin(radians(b-d)/2)^2)))
$$;
create function app.ct_inside(g public.gps_geofences,x float8,y float8) returns boolean
language plpgsql immutable strict set search_path='' as $$
declare p polygon;
begin
 if g.shape='circle' then return app.ct_km(g.lat,g.lon,x,y)*1000<=g.radius_m; end if;
 if g.shape='polygon' and jsonb_typeof(g.points)='array' and jsonb_array_length(g.points)>=3 then
  select ('('||string_agg('('||(v->>0)::float8||','||(v->>1)::float8||')',',' order by n)||')')::polygon
    into p from jsonb_array_elements(g.points) with ordinality q(v,n);
  return p @> point(x,y);
 end if;
 return null;
exception when invalid_text_representation then return null;
end $$;

-- Resolve coverage as of the observed movement, never from a future slot.
create function app.ct_log_departure(k uuid,b text,ts timestamptz,loc text,ended timestamptz,dist numeric)
returns void language plpgsql set search_path='' as $$
declare a record; m uuid; problem text; found_count int; key_ uuid; ref text;
begin
 for a in
  select t.id,t.base_id,t.job_file,t.job_file_state,j.ethos_customer,j.ethos_consignee,count(*) over() matches
  from public.allocation_trucks t join public.allocation_jobs j on j.id=t.job_id
  left join public.statuses st on st.id=coalesce(t.truck_status_id,j.status_id)
  where t.truck_id=k and t.status='active' and t.created_at<=ts
   and coalesce(st.name,'') not in ('Cancelled','Replaced','Back in Yard','Completed')
   and (t.finished_at is null or t.finished_at>ts)
   and app.ct_shift_start(t.date,case when t.slot='day' and app.base_has_shifts(t.base_id) then '1st' else t.slot end)<=ts
   and (app.ct_shift_end(t.date,case when t.slot='day' and app.base_has_shifts(t.base_id) then '3rd' else t.slot end)>ts
    or exists(select 1 from public.trip_lines l where l.allocation_truck_id=t.id and l.on_road and l.created_at<=ts)
    or exists(select 1 from public.truck_steps s where s.line_id=t.id and s.voided_at is null and s.step in ('loading','on_way','arrived','offloaded','on_way_back') and s.at<=ts)
    or exists(select 1 from public.ct_shift_handover h where h.allocation_truck_id=t.id and h.reported_at<=ts and h.state in ('loading','on_road','at_customer','offloading')
       and not exists(select 1 from public.ct_shift_handover n where n.truck_id=k and n.reported_at>h.reported_at and n.reported_at<=ts)))
   limit 1
 loop
  found_count:=a.matches;
  if found_count>1 then problem:='Overlapping assignments';exit;end if;
  key_:=a.id;ref:=a.job_file;b:=a.base_id;
  if ref is null then problem:=case when a.job_file_state='none_yet' then 'No file created' else 'File pending' end;
  elsif not exists(select 1 from public.ethos_sync_log where ok and mode='headers:orders' and at>now()-interval '45 minutes') then problem:='Ethos check overdue';
  elsif not exists(select 1 from app.ct_open_job_files() o where o.name=ref and (a.ethos_customer is null or a.ethos_customer=o.customer)
   and (a.ethos_consignee is null or app.normalize_name(o.consignee)=app.normalize_name(a.ethos_consignee))) then problem:='File requires review'; end if;
 end loop;
 if found_count is null then problem:='No allocation at departure';end if;
 if problem in ('File pending','No file created') and exists(select 1 from app.ct_followup f where f.kind='Temporary job' and f.allocation=key_ and (f.closed is null or f.closed>ts) and f.approved_at<=ts and f.file_due>ts) then problem:='Approved temporary file';end if;
 insert into app.ct_movements(truck,base,started,last_fix,stopped,km,location,allocation,file,finding)
 values(k,b,ts,ts,ended,dist,loc,key_,ref,coalesce(problem,'Covered')) on conflict do nothing returning id into m;
 if m is null then return; end if;
 if problem is not null and problem<>'Approved temporary file' then
  insert into app.ct_followup(truck,base,kind,move_id,detail,allocation,due)
  values(k,b,problem,m,loc,key_,now()+interval '15 minutes');
 end if;
end $$;

-- A quiet tracker never closes a customer visit. Two separate outside fixes or
-- the provider's departure are required. Do not infer a billable wait.
create function app.ct_monitor() returns void language plpgsql security definer set search_path='' as $$
declare p record; zone public.gps_geofences; v record; move_row app.ct_movements; ts timestamptz; arrival_ timestamptz; source_ text; prior timestamptz;
begin
 if not pg_try_advisory_xact_lock(hashtextextended('ct-monitor',0)) then return; end if;
 for p in select t.id k,t.base_id b,x.* from public.trucks t join public.gps_last_position x on x.truck_id=t.id
  where t.active and t.wialon_unit_id is not null and x.at is not null and x.at<=now()+interval '1 minute'
 loop
  if p.at>now()-interval '15 min' then
   select * into move_row from app.ct_movements where truck=p.k and stopped is null order by started desc limit 1;
   if p.speed>2 then
    if move_row.id is null then perform app.ct_log_departure(p.k,p.b,p.at,p.place,null,null);
    else update app.ct_movements set last_fix=p.at where id=move_row.id and last_fix<p.at;end if;
   elsif p.speed<=2 and move_row.last_fix<p.at then
    update app.ct_movements set stopped=p.at where id=move_row.id;
   end if;
  end if;
  if p.lat is null or p.lon is null then continue;end if;
  for zone in select * from public.gps_geofences where site_type='customer' loop
   if app.ct_inside(zone,p.lat,p.lon) then
    update app.ct_watch set last_inside=p.at,outside_since=null where truck=p.k and site=zone.wialon_id and departed is null and coalesce(last_inside,'-infinity')<p.at;
    if exists(select 1 from app.ct_watch where truck=p.k and site=zone.wialon_id and (departed is null or departed>=p.at)) then continue;end if;
    select arrived_at into arrival_ from public.site_visits where truck_id=p.k and geofence_id=zone.wialon_id and ongoing and arrived_at<=p.at order by arrived_at desc limit 1;
    source_:='Wialon arrival';
    if arrival_ is null then
     select max(ended_at) into arrival_ from public.gps_trips where truck_id=p.k and ended_at between p.at-interval '30 min' and p.at;
     source_:=case when arrival_ is null then 'First GPS fix (estimate)' else 'Drive end (estimate)' end;
    end if;
    insert into app.ct_watch(truck,base,site,place,arrived,evidence,last_inside)
     values(p.k,p.b,zone.wialon_id,zone.name,coalesce(arrival_,p.at),source_,p.at) on conflict do nothing;
   elsif not app.ct_inside(zone,p.lat,p.lon) and p.at>=now()-interval '15 minutes' then
    update app.ct_watch set departed=case when p.at>outside_since then outside_since end,
     outside_since=coalesce(outside_since,p.at)
     where truck=p.k and site=zone.wialon_id and departed is null and last_inside is not null and p.at>last_inside;
   end if;
  end loop;
 end loop;
 -- A route is optional. Compare fresh positions only against the planned path.
 update app.ct_followup f set route_alert=true
 from public.gps_last_position x where f.kind='Route check' and f.closed is null and x.truck_id=f.truck
 and x.at>=f.opened and x.at>=now()-interval '15 minutes' and x.lat is not null and x.lon is not null
 and f.route_path is not null and not f.route_alert
 and not exists(
  select 1 from jsonb_array_elements(f.route_path) with ordinality u(pt,n)
  cross join lateral (select f.route_path->(n::int) as next_pt) z
  where next_pt is not null and
   point(x.lat*111.2,x.lon*111.2*cos(radians(x.lat))) <->
   lseg(point((pt->>0)::float8*111.2,(pt->>1)::float8*111.2*cos(radians(x.lat))),
        point((next_pt->>0)::float8*111.2,(next_pt->>1)::float8*111.2*cos(radians(x.lat)))) <= f.corridor_km);
 -- Reconcile completed GPS segments missed between polls, without creating another
 -- departure for a fix already covered by the same segment.
 for v in select g.*,t.base_id from public.gps_trips g join public.trucks t on t.id=g.truck_id
  where t.active and g.started_at>=now()-interval '24 hours' and g.ended_at is not null and g.km>=2
  and not exists(select 1 from app.ct_movements x where x.truck=g.truck_id and x.started between g.started_at and g.ended_at)
 loop
  perform app.ct_log_departure(v.truck_id,v.base_id,v.started_at,'GPS history',v.ended_at,v.km);
 end loop;
 update app.ct_movements m set km=g.km,stopped=coalesce(m.stopped,g.ended_at)
 from public.gps_trips g where g.truck_id=m.truck and m.started between g.started_at and g.ended_at and m.km is null and g.ended_at>=m.last_fix;
 -- Provider visits also cover stays between polls. Prefer a verified manual queue time.
 for v in select s.*,t.base_id from public.site_visits s join public.trucks t on t.id=s.truck_id
  where s.site_type='customer' and s.arrived_at is not null and (s.ongoing or s.left_at>now()-interval '7 days')
 loop
  update app.ct_watch w set departed=coalesce(w.departed,v.left_at),
   arrived=case when w.evidence like '%(estimate)' then v.arrived_at else w.arrived end,
   evidence=case when w.evidence like '%(estimate)' then 'Wialon arrival' else w.evidence end
   where w.truck=v.truck_id and w.site=v.geofence_id and w.arrived<=coalesce(v.left_at,now()) and coalesce(w.departed,now())>=v.arrived_at;
  if not found then
   insert into app.ct_watch(truck,base,site,place,arrived,evidence,departed)
    values(v.truck_id,v.base_id,v.geofence_id,v.geofence_name,v.arrived_at,'Wialon arrival',v.left_at) on conflict do nothing;
  end if;
 end loop;
 update app.ct_watch w set client=c.id,customer=c.name,free_hours=coalesce(g.free_hours,c.free_hours),stop_rule=coalesce(t.stop_rule,'exit')
 from public.client_geofences g join public.clients c on c.id=g.client_id and c.active left join app.ct_terms t on t.client=c.id
 where w.site=g.wialon_geofence_id and (w.departed is null or w.client is null) and
  (select count(*) from public.client_geofences x where x.wialon_geofence_id=w.site)=1;
 insert into app.ct_followup(truck,base,kind,visit_id,detail,due)
 select w.truck,w.base,'Customer delay',w.id,w.place,w.arrived+w.free_hours*interval '1 hour'
 from app.ct_watch w where w.departed is null and w.free_hours is not null
 and (case w.stop_rule when 'offload' then w.offload when 'paperwork' then w.paperwork end) is null
 and now()>=w.arrived+greatest(w.free_hours-4,w.free_hours*0.75)*interval '1 hour'
 and not exists(select 1 from app.ct_followup f where f.visit_id=w.id);
end $$;

-- Officers with explicit case-work permission may take or hand over a case.
-- Viewer access alone never permits a write.
create function public.ct_track_action(p jsonb) returns void language plpgsql security definer set search_path='' as $$
declare op text:=p->>'op'; k uuid:=(p->>'truck')::uuid; obj uuid:=nullif(p->>'id','')::uuid;
 b text; actor text; note text:=left(nullif(trim(p->>'note'),''),500); deadline timestamptz:=nullif(p->>'due','')::timestamptz;
 f app.ct_followup; w app.ct_watch; ts timestamptz:=nullif(p->>'at','')::timestamptz; file_ text; cid uuid; site_ bigint;
begin
 select full_name into actor from public.profiles where id=auth.uid() and active and not must_change_password;
 if actor is null or not (app.has_perm('job_control') or app.has_perm('shift.reopen') or app.has_perm('users')) then raise exception 'Tracking work permission required'; end if;
 if note is null then raise exception 'Record the reason or evidence'; end if;
 if op='terms' then
  if not app.has_perm('users') or not app.ct_sees('delays') or nullif(p->>'hours','') is null then raise exception 'Administrator required'; end if;
  cid:=(p->>'client')::uuid;site_:=(p->>'site')::bigint;
  if not exists(select 1 from public.clients where id=cid and active) or not exists(select 1 from public.gps_geofences where wialon_id=site_ and site_type='customer') then raise exception 'Choose an active customer and customer site';end if;
  perform pg_advisory_xact_lock(site_);
  if exists(select 1 from public.client_geofences where wialon_geofence_id=site_ and client_id<>cid) then raise exception 'This zone already belongs to another customer. Review the mapping first';end if;
  update public.client_geofences set free_hours=(p->>'hours')::numeric where wialon_geofence_id=site_ and client_id=cid;
  if not found then insert into public.client_geofences(client_id,wialon_geofence_id,created_by,role,free_hours) values(cid,site_,auth.uid(),'site',(p->>'hours')::numeric);end if;
  insert into app.ct_terms values(cid,p->>'stop') on conflict(client) do update set stop_rule=excluded.stop_rule;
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
   if op='close' then
    if f.kind='Customer delay' and exists(select 1 from app.ct_watch where id=f.visit_id and departed is null and case stop_rule when 'offload' then offload when 'paperwork' then paperwork end is null) then raise exception 'Record release evidence or schedule the next check';end if;
    if f.kind='Temporary job' then
     select a.job_file into file_ from public.allocation_trucks a join public.ethos_sales_orders o on o.name=a.job_file and o.docstatus=1 and o.status<>'Cancelled' where a.id=f.allocation;
     if file_ is null then raise exception 'Attach a valid Ethos job file before closing this approval';end if;
    end if;
    update app.ct_followup set closed=now(),owner_name=actor,detail=note,updated=clock_timestamp(),resolved_file=file_ where id=obj;
   elsif op in ('take','handover') then
    if deadline is null or deadline<=now() or (op='handover' and nullif(trim(p->>'owner'),'') is null) then raise exception 'Enter the next owner and future check time';end if;
    update app.ct_followup set owner_name=case when op='take' then actor else left(p->>'owner',100) end,
     due=deadline,detail=note,updated=clock_timestamp(),handed=op='handover' where id=obj;
   else raise exception 'Unknown case update'; end if;
  end if;
 end if;
 insert into app.ct_journal(object_id,kind,actor,note,details) values(obj,op,auth.uid(),note,p-'note');
end $$;

create function public.ct_tracking_desk() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare cases boolean:=app.ct_sees('alerts'); delays boolean:=app.ct_sees('delays'); admin_ boolean:=app.has_perm('users');
begin
 if not (cases or delays) or not exists(select 1 from public.profiles where id=auth.uid() and active and not must_change_password) then raise exception 'Tracking access required';end if;
 return jsonb_build_object('work',app.has_perm('job_control') or app.has_perm('shift.reopen') or admin_,
  'approve',app.has_perm('shift.reopen') or admin_,'admin',admin_,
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
revoke execute on function app.ct_monitor(),app.ct_log_departure(uuid,text,timestamptz,text,timestamptz,numeric),app.ct_inside(public.gps_geofences,float8,float8),app.ct_km(float8,float8,float8,float8) from public,anon,authenticated;
