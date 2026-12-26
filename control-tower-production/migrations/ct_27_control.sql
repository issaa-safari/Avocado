-- Run once in the Control Tower project, in one transaction.
-- Store decisions at departure separately from later corrective action.
select pg_advisory_xact_lock(hashtextextended('ct-monitor',0));
create table app.ct_policy(
 singleton boolean primary key default true check(singleton),
 detect numeric not null default .5, alert numeric not null default 2,
 escalate numeric not null default 5, management numeric not null default 10,
 speed integer not null default 80 check(speed between 1 and 200),
 road_min int not null default 30, dispatch_min int not null default 120,
 border_min int not null default 720, port_min int not null default 360,
 check(0<detect and detect<alert and alert<escalate and escalate<management and management<=1000),
 check(least(road_min,dispatch_min,border_min,port_min)>0)
);
insert into app.ct_policy default values;
create table app.ct_permits(
 id uuid primary key default gen_random_uuid(),truck uuid not null,base text not null,
 purpose text not null check(purpose in ('Workshop','Fuelling','Inspection','Yard movement','Repositioning')),
 starts timestamptz not null default now(), expires timestamptz not null,reason text not null,
 manager uuid not null, check(expires>starts)
);
create table app.ct_fix(
 truck uuid primary key,at timestamptz,lat float8,lon float8,speed int,rest timestamptz,
 site bigint,zone text,since timestamptz, fast_since timestamptz
);
create table app.ct_gaps(truck uuid,base text,starts timestamptz,ends timestamptz,primary key(truck,starts));
create table app.ct_contract(site bigint primary key, warning numeric not null check(warning>=0));
alter table app.ct_watch add warning numeric, add activity text, add entry_fix jsonb, add exit_fix jsonb;
alter table app.ct_movements add stage int, add permit uuid, add expires timestamptz,
 add verified boolean, add first_fix jsonb,add file_created timestamptz;
alter table app.ct_followup add eta_risk boolean default false, add episode text, add acknowledged timestamptz,
 add department text,add escalated timestamptz,add management_at timestamptz,
 add rollover timestamptz,add priority int default 1,add missed timestamptz;
-- Keep old findings intact and continue measuring already open legs.
update app.ct_movements set stage=0,verified=finding='Covered' where stopped is null;
update app.ct_followup set episode='move/'||move_id where move_id in (select id from app.ct_movements where stopped is null);
create unique index ct_episode on app.ct_followup(truck,episode);
create index ct_journal_object on app.ct_journal(object_id,at);
create index ct_new_moves on app.ct_movements(started);
revoke all on app.ct_fix,app.ct_permits,app.ct_contract,app.ct_policy,app.ct_gaps from public,anon,authenticated;

create function app.ct_shift_boundary(b text,ts timestamptz) returns timestamptz
language sql stable set search_path='' as $$
 with localtime_ as(select ts at time zone 'Africa/Nairobi' t)
 select case when not app.base_has_shifts(b) then app.ct_shift_start(t::date,'day')
 when t::time<'06:00' then app.ct_shift_start(t::date-1,'3rd')
 when t::time<'15:30' then app.ct_shift_start(t::date,'1st')
 when t::time<'23:00' then app.ct_shift_start(t::date,'2nd')
 else app.ct_shift_start(t::date,'3rd') end from localtime_
$$;

-- Only an effective allocation or a unique, recent submitted truck-specific
-- Ethos departure can supply an actual file. Never infer one from similarity.
create function app.ct_coverage(k uuid,ts timestamptz)
returns table(line uuid,base_ text,ref text,valid boolean,created timestamptz,issue text,expires_ timestamptz)
language plpgsql stable set search_path='' as $$
declare a record; o record;
begin
 valid:=false;
 for a in
  select t.id,t.base_id,case when t.updated_at<=ts or t.updated_at is null then t.job_file end job_file,t.job_file_state,j.ethos_customer,j.ethos_consignee,count(*) over() matches
  from public.allocation_trucks t join public.allocation_jobs j on j.id=t.job_id
  left join public.statuses st on st.id=coalesce(t.truck_status_id,j.status_id)
  where t.truck_id=k and t.status='active' and t.created_at<=ts
   and coalesce(st.name,'') not in ('Cancelled','Replaced','Back in Yard','Completed')
   and (t.finished_at is null or t.finished_at>ts)
   and app.ct_shift_start(t.date,case when t.slot='day' and app.base_has_shifts(t.base_id) then '1st' else t.slot end)<=ts
   and (app.ct_shift_end(t.date,case when t.slot='day' and app.base_has_shifts(t.base_id) then '3rd' when lower(t.slot)='day' then 'Day' else t.slot end)>ts
    or exists(select 1 from public.trip_lines l where l.allocation_truck_id=t.id and l.on_road and l.created_at<=ts)
    or exists(select 1 from public.truck_steps s where s.line_id=t.id and s.voided_at is null and s.step in ('loading','on_way','arrived','offloaded','on_way_back') and s.at<=ts)
    or exists(select 1 from public.ct_shift_handover h where h.allocation_truck_id=t.id and h.reported_at<=ts and h.state in ('loading','on_road','at_customer','offloading')
       and not exists(select 1 from public.ct_shift_handover n where n.truck_id=k and n.reported_at>h.reported_at and n.reported_at<=ts)))
   limit 1
 loop

  if a.matches>1 then issue:='Overlapping assignments';return next;return;end if;
  line:=a.id;base_:=a.base_id;ref:=a.job_file;
  if ref is null then
   select f.file_due into expires_ from app.ct_followup f where f.kind='Temporary job' and f.allocation=line
    and (f.closed is null or f.closed>ts) and f.approved_at<=ts and f.file_due>ts limit 1;
  end if;
 end loop;
 if line is null then
  select min(t.so_name) into ref from public.ethos_delivery_trips t
  join public.ct_erp_companies x on x.company=t.company and x.enabled
  where t.truck_id=k and t.docstatus=1 and t.status is distinct from 'Cancelled'
   and t.source_system='ethos-apft' and t.departure_time between ts-interval '2 hours' and ts
   and t.created_at<=ts having count(distinct t.so_name)=1;
 end if;
 if ref is not null then
  -- Evaluate revision eligibility only for this order, rather than scanning
  -- the full catalogue for each truck.
  select x.* into o from public.ethos_sales_orders x
   join public.ct_erp_companies co on co.company=x.company and co.enabled
   where x.name=ref and x.source_system='ethos-apft' and x.docstatus=1 and x.diesel_sale is false
    and coalesce(x.status,'') not in ('Closed','Cancelled','Completed')
    and coalesce(x.delivery_status,'')<>'Fully Delivered' and coalesce(x.per_delivered,0)<100
    and app.job_file_current(ref)=ref;
  created:=o.created_at;
  if not exists(select 1 from public.ethos_sync_log where ok and mode='headers:orders' and at>now()-interval '45 minutes') then issue:='Ethos check overdue';
  elsif o.name is null or o.created_at is null or o.created_at>ts then issue:='File requires review';
  elsif line is not null and ((a.ethos_customer is not null and a.ethos_customer is distinct from o.customer)
   or (a.ethos_consignee is not null and app.normalize_name(a.ethos_consignee) is distinct from app.normalize_name(o.consignee))) then issue:='File requires review';
  else valid:=true;end if;
 end if;
 issue:=coalesce(issue,case when expires_ is not null then 'Approved temporary file'
 when line is null and not valid then 'Unauthorised movement' when line is null then 'Allocation missing'
 when not valid then 'Job file missing' else 'Authorised' end);
 return next;
end $$;

create or replace function app.ct_log_departure(k uuid,b text,ts timestamptz,loc text,ended timestamptz,dist numeric)
returns void language plpgsql set search_path='' as $$
declare c record; r app.ct_permits;
begin
 select * into c from app.ct_coverage(k,ts);
 select * into r from app.ct_permits where truck=k and starts<=ts and expires>ts and base=coalesce(c.base_,b) order by starts desc limit 1;
 insert into app.ct_movements(truck,base,started,last_fix,stopped,km,location,allocation,file,finding,verified,stage,permit,expires,file_created,first_fix)
 values(k,coalesce(c.base_,b),ts,coalesce(ended,ts),ended,dist,loc,c.line,c.ref,coalesce('Approved · '||r.purpose,c.issue),
  c.valid,0,r.id,coalesce(r.expires,c.expires_),c.created,
  (select jsonb_build_array(x.lat,x.lon,x.speed) from public.gps_last_position x where x.truck_id=k and x.at=ts))
 on conflict do nothing;
end $$;

-- One durable case per source event. Replaying a fix cannot reopen a closed case.
create function app.ct_case(k uuid,b text,typ text,key_ text,info text,level_ int default 1,
 m uuid default null,visit uuid default null,deadline timestamptz default null) returns void
language plpgsql set search_path='' as $$
declare obj uuid;
begin
 insert into app.ct_followup as f(truck,base,kind,episode,detail,priority,move_id,visit_id,due,escalated,management_at)
 values(k,b,typ,key_,info,level_,m,visit,coalesce(deadline,now()+interval '15 minutes'),
  case when level_>=3 then now() end,case when level_>=4 then now() end)
 on conflict(truck,episode) do update set priority=excluded.priority,kind=excluded.kind,
  escalated=coalesce(f.escalated,excluded.escalated),management_at=coalesce(f.management_at,excluded.management_at),
  updated=clock_timestamp() where f.closed is null and f.priority<excluded.priority
 returning id into obj;
 if obj is not null then
  insert into app.ct_journal(object_id,kind,note) values(obj,case when level_>=4 then 'Management alert' when level_>=3 then 'Escalated' else typ end,info);
 end if;
end $$;

create function app.ct_evaluate() returns void language plpgsql set search_path='' as $$
declare m record; cfg app.ct_policy; n int; c record; f record;
begin
 select * into cfg from app.ct_policy;
 for m in select * from app.ct_movements where stage is not null and (stopped is null or started>now()-interval '2 days') loop
  n:=case when m.km>=cfg.management then 4 when m.km>=cfg.escalate then 3 when m.km>=cfg.alert then 2 when m.km>=cfg.detect then 1 else 0 end;
  if n>m.stage then
   update app.ct_movements set stage=n where id=m.id;
   insert into app.ct_journal(object_id,kind,note) values(m.id,m.finding,round(m.km,2)||' km');
  end if;

  if m.finding in ('Authorised','Covered') or m.expires>=coalesce(m.stopped,now()) or n<2 then continue;end if;
  if m.expires is not null and m.allocation is not null and m.verified then continue;end if;
  perform app.ct_case(m.truck,m.base,case when m.expires is not null then 'Approval expired' else m.finding end,
   'move/'||m.id,concat_ws(' · ',m.location,round(m.km,2)||' km',m.finding),n,m.id);
 end loop;
 -- A later allocation may resolve only its own journey. Never rewrite the departure.
 for f in select x.id,x.truck,x.base,journey.started,journey.stopped,journey.allocation,journey.file,journey.id movement
  from app.ct_followup x join app.ct_movements journey on journey.id=x.move_id
  where x.closed is null and journey.stage is not null and (journey.stopped is null or journey.allocation is not null)
  and exists(select 1 from public.allocation_trucks a where a.truck_id=x.truck and a.job_file is not null and a.status='active')
 loop
  select * into c from app.ct_coverage(f.truck,now());
  if c.issue='Authorised' and c.base_=f.base and (f.allocation is null or f.allocation=c.line) and (f.file is null or f.file=c.ref) then
   update app.ct_followup set closed=now(),updated=clock_timestamp(),resolved_file=c.ref,allocation=c.line where id=f.id and closed is null;
   if found then insert into app.ct_journal(object_id,kind,note,details) values(f.id,'Verified coverage',c.ref,jsonb_build_object('line',c.line,'created',c.created));end if;
  end if;
 end loop;
end $$;

-- Fresh fixes add straight-line legs once. Wialon trip distances reconcile
-- between-poll travel. A quiet device does not prove a stop or site exit.
create or replace function app.ct_monitor() returns void language plpgsql security definer set search_path='' as $$
declare p record; zone public.gps_geofences; v record; m app.ct_movements; arrival_ timestamptz; source_ text;
 cfg app.ct_policy; prev app.ct_fix; leg numeric; rest_ timestamptz; fast timestamptz; since_ timestamptz;
 visitrow record; bound timestamptz; active_line record; approved boolean; driving boolean;
begin
 if not pg_try_advisory_xact_lock(hashtextextended('ct-monitor',0)) then return; end if;
 select * into cfg from app.ct_policy;
 for p in select t.id k,t.base_id b,x.* from public.trucks t join public.gps_last_position x on x.truck_id=t.id
  where t.active and t.wialon_unit_id is not null and x.at is not null and x.at<=now()+interval '1 minute'
 loop
  select * into prev from app.ct_fix where truck=p.k;
  select * into m from app.ct_movements where truck=p.k and stopped is null order by started desc limit 1;
  update app.ct_gaps set ends=p.at where truck=p.k and ends is null and p.at>starts;
  if p.at<now()-interval '15 min' then
   if p.speed>2 or (m.id is not null and prev.rest is null) or exists(select 1 from public.trip_lines tl where tl.truck_id=p.k and tl.on_road and tl.arrived_at is null and tl.created_at>now()-interval '7 days') then
    insert into app.ct_gaps values(p.k,p.b,p.at+interval '15 minutes',null) on conflict do nothing;
    perform app.ct_case(p.k,p.b,'GPS offline','gap/'||extract(epoch from p.at),'Last heard '||p.at||' · '||coalesce(p.place,'Unknown'),2);
   end if;
  elsif p.lat is not null and p.lon is not null and p.speed is not null then
   select * into zone from public.gps_geofences g where g.site_type in ('yard','border','loading','customer','workshop','port')
    and app.ct_inside(g,p.lat,p.lon) order by case g.site_type when 'customer' then 0 else 1 end,g.wialon_id limit 1;
   since_:=case when prev.site=zone.wialon_id then prev.since else coalesce(
    (select max(s.arrived_at) from public.site_visits s where s.truck_id=p.k and s.geofence_id=zone.wialon_id and s.ongoing and s.arrived_at<=p.at),p.at) end;
   if prev.at is null or p.at>prev.at then
    leg:=case when prev.at>=p.at-interval '15 min' then app.ct_km(prev.lat,prev.lon,p.lat,p.lon) else 0 end;
    driving:=p.speed>2 or leg>=cfg.detect;
    rest_:=case when not driving then coalesce(prev.rest,p.at) end;
    fast:=case when p.speed>cfg.speed then coalesce(prev.fast_since,p.at) end;
    if m.id is not null and m.last_fix<p.at and (prev.rest<=p.at-interval '5 minutes' or m.last_fix<p.at-interval '30 min') then
     update app.ct_movements set stopped=greatest(m.last_fix,prev.rest) where id=m.id;
     m:=null;
    end if;
    if m.id is null and driving then
     perform app.ct_log_departure(p.k,p.b,p.at,p.place,null,leg);
    elsif m.id is not null and p.at>m.last_fix then
     update app.ct_movements set last_fix=p.at,km=coalesce(km,0)+case when driving or prev.speed>2 then leg else 0 end where id=m.id;
    end if;
    if fast is not null then perform app.ct_case(p.k,p.b,'Speeding','speed/'||extract(epoch from fast),p.speed||' km/h · limit '||cfg.speed||' · '||coalesce(p.place,''),2);end if;
    insert into app.ct_fix values(p.k,p.at,p.lat,p.lon,p.speed,rest_,zone.wialon_id,zone.site_type,since_,fast)
     on conflict(truck) do update set at=p.at,lat=p.lat,lon=p.lon,speed=p.speed,rest=rest_,site=zone.wialon_id,zone=zone.site_type,since=since_,fast_since=fast;
   else rest_:=prev.rest;end if;
   approved:=exists(select 1 from app.ct_permits r where r.truck=p.k and r.expires>now());
   if zone.site_type='border' and p.at>=since_+cfg.border_min*interval '1 minute' then
    perform app.ct_case(p.k,p.b,'Border delay','border/'||extract(epoch from since_),zone.name);
   elsif (zone.site_type='port' or (zone.site_type='loading' and zone.name~*'(port|terminal|ICD|freight)')) and p.at>=since_+cfg.port_min*interval '1 minute' then
    perform app.ct_case(p.k,p.b,'Port delay','port/'||extract(epoch from since_),zone.name);
   elsif zone.site_type is null and rest_<=p.at-cfg.road_min*interval '1 minute' and not approved
    and exists(select 1 from app.ct_movements z where z.truck=p.k and z.started<=rest_ and z.last_fix>=rest_-interval '15 min') then
    perform app.ct_case(p.k,p.b,'Unexplained stop','road/'||extract(epoch from rest_),p.place,2);
   end if;
   if not approved and rest_<=p.at-interval '24 hours' then
    perform app.ct_case(p.k,p.b,'Idle truck','idle/'||extract(epoch from rest_),p.place,
     case when p.at-rest_>=interval '72h' then 3 when p.at-rest_>=interval '48h' then 2 else 1 end);
   end if;
   select a.*,j.to_place_id,j.client_id,j.ethos_customer,h.wialon_geofence_id expected,c.name cargo,
    greatest(a.created_at,app.ct_shift_start(a.date,case when a.slot='day' and app.base_has_shifts(a.base_id) then '1st' else a.slot end)) planned
    into active_line from public.allocation_trucks a join public.allocation_jobs j on j.id=a.job_id
    left join public.places h on h.id=j.to_place_id left join public.cargo_types c on c.id=j.cargo_type_id
    where a.truck_id=p.k and a.status='active' and a.finished_at is null and a.created_at<=p.at
    and a.id=(select line from app.ct_coverage(p.k,p.at) where line is not null)
    order by a.date desc,a.created_at desc limit 1;
   if active_line.id is not null then
    if zone.site_type='yard' and p.speed<=2 and active_line.planned<=p.at-cfg.dispatch_min*interval '1 minute'
     and not exists(select 1 from app.ct_movements x where x.truck=p.k and x.started>=active_line.planned and x.km>=cfg.detect) then
     perform app.ct_case(p.k,active_line.base_id,'Delayed dispatch','dispatch/'||active_line.id,zone.name);
    end if;
    if zone.site_type='customer' and since_>=active_line.planned and
     (active_line.expected is not null or exists(select 1 from public.place_geofences where place_id=active_line.to_place_id)
      or exists(select 1 from public.allocation_job_sites where job_id=active_line.job_id))
     and zone.wialon_id is distinct from active_line.expected
     and not exists(select 1 from public.place_geofences where place_id=active_line.to_place_id and wialon_geofence_id=zone.wialon_id)
     and not exists(select 1 from public.allocation_job_sites where job_id=active_line.job_id and wialon_geofence_id=zone.wialon_id) then
     perform app.ct_case(p.k,active_line.base_id,'Wrong destination','dest/'||active_line.id||'/'||zone.wialon_id,zone.name,2);
    end if;
    if p.speed>2 and lower(active_line.cargo)='empty' and not approved then
     perform app.ct_case(p.k,active_line.base_id,'Empty running','empty/'||active_line.id,p.place);
    end if;
   end if;
  end if;
  if p.lat is null or p.lon is null then continue;end if;
  for zone in select * from public.gps_geofences where site_type='customer' loop
   if app.ct_inside(zone,p.lat,p.lon) then
    update app.ct_watch set last_inside=p.at,outside_since=null,exit_fix=null where truck=p.k and site=zone.wialon_id and departed is null and coalesce(last_inside,'-infinity')<p.at;
    if exists(select 1 from app.ct_watch where truck=p.k and site=zone.wialon_id and (departed is null or departed>=p.at)) then continue;end if;
    select arrived_at into arrival_ from public.site_visits where truck_id=p.k and geofence_id=zone.wialon_id and ongoing and arrived_at<=p.at order by arrived_at desc limit 1;
    source_:='Wialon arrival';
    if arrival_ is null then
     select max(ended_at) into arrival_ from public.gps_trips where truck_id=p.k and ended_at between p.at-interval '30 min' and p.at;
     source_:=case when arrival_ is null then 'First GPS fix (estimate)' else 'Drive end (estimate)' end;
    end if;
    insert into app.ct_watch(truck,base,site,place,arrived,evidence,last_inside,entry_fix)
     values(p.k,p.b,zone.wialon_id,zone.name,coalesce(arrival_,p.at),source_,p.at,jsonb_build_array(p.lat,p.lon,p.at)) on conflict do nothing;
   elsif not app.ct_inside(zone,p.lat,p.lon) and p.at>=now()-interval '15 minutes' then
    update app.ct_watch set departed=case when p.at>outside_since then outside_since end,
     exit_fix=coalesce(exit_fix,jsonb_build_array(p.lat,p.lon,p.at)),outside_since=coalesce(outside_since,p.at)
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


 -- An ETA is already at risk if even the straight-line distance to the
 -- last planned point cannot be covered at the company speed limit.
 update app.ct_followup f set eta_risk=true,updated=clock_timestamp()
 from public.gps_last_position x where f.kind='Route check' and f.closed is null and x.truck_id=f.truck
 and x.at>=f.opened and x.at>=now()-interval '15 minutes' and f.eta>now() and not f.eta_risk
 and f.route_path is not null and app.ct_km(x.lat,x.lon,(f.route_path->-1->>0)::float8,(f.route_path->-1->>1)::float8)
    >cfg.speed*extract(epoch from f.eta-x.at)/3600;
 for v in select g.*,t.base_id from public.gps_trips g join public.trucks t on t.id=g.truck_id
  where t.active and g.started_at>=now()-interval '24 hours' and g.ended_at is not null and g.km>=cfg.detect
  -- Wialon may report the polling boundary as the end of an active trip.
  and (g.ended_at<now()-interval '15 min' or exists(select 1 from app.ct_fix fx where fx.truck=g.truck_id and fx.rest is not null and fx.at>=g.ended_at))
 loop
  select * into m from app.ct_movements x where x.truck=v.truck_id and x.started<=v.ended_at
   and coalesce(x.stopped,x.last_fix)>=v.started_at order by x.started limit 1;
  if m.id is null then perform app.ct_log_departure(v.truck_id,v.base_id,v.started_at,'GPS history',v.ended_at,v.km);
  elsif m.stage is not null and m.started>=v.started_at and m.last_fix<=v.ended_at+interval '5 minutes' then
   update app.ct_movements set km=greatest(km,v.km),stopped=coalesce(stopped,v.ended_at) where id=m.id and (km<v.km or km is null or stopped is null);
  end if;
 end loop;
 perform app.ct_evaluate();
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

 update app.ct_watch x set warning=least(x.free_hours,coalesce((select y.warning from app.ct_contract y where y.site=x.site),greatest(x.free_hours-4,x.free_hours*.75)))
 where x.departed is null and x.free_hours is not null;
 for visitrow in select * from app.ct_watch where departed is null and free_hours is not null
  and (case stop_rule when 'offload' then offload when 'paperwork' then paperwork end) is null
  and now()>=arrived+warning*interval '1 hour'
 loop
  update app.ct_followup set episode='visit/'||visitrow.id where visit_id=visitrow.id and episode is null;
  bound:=visitrow.arrived+visitrow.free_hours*interval '1 hour';
  perform app.ct_case(visitrow.truck,visitrow.base,'Customer delay','visit/'||visitrow.id,visitrow.place||' · free until '||to_char(bound at time zone 'Africa/Nairobi','DD Mon HH24:MI')||' EAT',
    case when now()>=bound then 2 else 1 end,null,visitrow.id,bound);
 end loop;
 for v in select a.id,a.base_id,a.truck_id,a.job_file from public.allocation_trucks a
  where a.status='active' and a.finished_at is null and exists(select 1 from public.truck_steps h where h.line_id=a.id and h.step='offloaded' and h.voided_at is null and h.at<now()-interval '1 hour')
 loop perform app.ct_case(v.truck_id,v.base_id,'Unclosed job','open/'||v.id,coalesce(v.job_file,'Confirm release'));end loop;
 for v in select g.*,t.base_id from public.gps_events g join public.trucks t on t.id=g.truck_id
  where t.active and g.kind='speeding' and g.max_speed>cfg.speed and g.started_at>=now()-interval '24 hours'
  and not exists(select 1 from app.ct_followup f where f.truck=t.id and f.kind='Speeding' and f.opened between g.started_at-interval '3 min' and coalesce(g.ended_at,now())+interval '3 min')
 loop perform app.ct_case(v.truck_id,v.base_id,'Speeding','event/'||v.id,v.max_speed||' km/h · Wialon',2);end loop;
 for v in select *,app.ct_shift_boundary(base,now()) boundary from app.ct_followup where closed is null loop
  if v.opened<v.boundary and v.rollover is distinct from v.boundary then
   update app.ct_followup set handed=true,rollover=v.boundary,updated=clock_timestamp() where id=v.id and closed is null;
   insert into app.ct_journal(object_id,kind,note) values(v.id,'Shift handover',coalesce(v.owner_name,'Unassigned'));
  end if;
  if v.owner_name is not null and v.due<now() and v.missed is distinct from v.due then
   update app.ct_followup set missed=v.due where id=v.id;
   insert into app.ct_journal(object_id,kind,note) values(v.id,'Missed follow-up',v.owner_name);
  end if;
  if v.priority<2 and (v.route_alert or v.eta_risk or v.eta<now() or v.file_due<now()) then
   update app.ct_followup set priority=2,updated=clock_timestamp() where id=v.id;
   insert into app.ct_journal(object_id,kind,note) values(v.id,'Urgent',case when v.route_alert then 'Route deviation' when v.eta_risk then 'ETA at risk' when v.eta<now() then 'ETA passed' else 'File deadline passed' end);
  end if;
 end loop;
end $$;
revoke execute on function app.ct_shift_boundary(text,timestamptz),app.ct_coverage(uuid,timestamptz),
 app.ct_evaluate(),app.ct_case(uuid,text,text,text,text,int,uuid,uuid,timestamptz) from public,anon,authenticated;
