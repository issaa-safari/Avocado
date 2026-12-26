-- ct_30: shared customer sites.
-- One delivery site (Wialon geofence) can serve several customers. A customer visit now takes
-- its customer, free hours and clock-stop rule from the truck's job at arrival time, not from
-- the zone alone. Only offloading is charged. Arrival stays the Wialon geofence entry time.
--
-- Order used for each visit:
--  1. An officer's decision for this truck, site and EAT day (visit_decisions).
--  2. The truck's assignment at arrival (app.ct_coverage): job file owner set by job control,
--     else the allocation's operational party (consignee when one was chosen, else client).
--     The site must fit the job: a job site, one of that customer's own sites, or a geofence of
--     the To or From place that no customer is linked to. From-place-only is loading: not charged.
--  3. No assignment, or the site is not on the job: the zone's customer if it has exactly one.
--  4. Otherwise the visit stays unmapped for review.
-- Free hours: the customer's hours at that site, else the customer's default hours.
--
-- Apply once, in one transaction, after ct_29. Test with a rollback first.
-- Replaces app.ct_monitor, public.ct_track_action, public.ct_tracking_desk,
-- public.ct_tracking_report and public.ct_customer_place (bodies taken from the live
-- 26 December definitions; only the parts marked ct_30 change).

alter table app.ct_watch
 add column if not exists line_id uuid,
 add column if not exists job_file text,
 add column if not exists auto_activity text,
 add column if not exists matched_by text;
comment on column app.ct_watch.auto_activity is 'ct_30: Loading or Offloading from the job. Staff activity, when set, wins.';
comment on column app.ct_watch.matched_by is 'ct_30: how the customer was found for this visit.';

-- Geofences a place covers: its links plus the legacy single geofence.
create or replace function app.ct_place_sites(p_place uuid) returns setof bigint
language sql stable security definer set search_path='' as $$
 select g.wialon_geofence_id from public.place_geofences g where g.place_id=p_place
 union select h.wialon_geofence_id from public.places h where h.id=p_place and h.wialon_geofence_id is not null
$$;

create or replace function app.ct_attribute(w app.ct_watch)
 returns table(client uuid, free_hours numeric, stop_rule text, line_id uuid, job_file text, activity text, method text)
language plpgsql stable security definer set search_path='' as $$
#variable_conflict use_variable
declare a record; d public.visit_decisions; owner_ uuid; to_ boolean:=false; from_ boolean:=false; job_ boolean:=false;
 links int; only_ uuid;
begin
 select t.id,t.job_file,j.id job_id,j.client_id,j.from_place_id,j.to_place_id into a
  from app.ct_coverage(w.truck,w.arrived) cv
  join public.allocation_trucks t on t.id=cv.line
  join public.allocation_jobs j on j.id=t.job_id
  where cv.line is not null limit 1;
 line_id:=a.id; job_file:=a.job_file;
 select * into d from public.visit_decisions x where x.truck_id=w.truck and x.geofence_id=w.site
  and x.arrived_date=(w.arrived at time zone 'Africa/Nairobi')::date;
 if d.id is not null and d.decision='wrong' then
  method:='Officer: not a customer stop'; return next; return;
 end if;
 if a.id is not null then
  job_:=exists(select 1 from public.allocation_job_sites s where s.job_id=a.job_id and s.wialon_geofence_id=w.site);
  to_:=a.to_place_id is not null and w.site in (select app.ct_place_sites(a.to_place_id));
  from_:=a.from_place_id is not null and w.site in (select app.ct_place_sites(a.from_place_id));
  if a.job_file is not null then
   select x.client_id into owner_ from public.job_file_owners x where x.job_file=app.job_file_base(a.job_file);
  end if;
  client:=coalesce(owner_,a.client_id);
 end if;
 if d.id is not null then
  client:=d.client_id; method:='Officer decision';
  activity:=case when job_ or to_ then 'Offloading' when from_ then 'Loading' end;
 -- A general place (ATHI-RIVER, NAIROBI) covers many sites: it names the customer only at a site
 -- with no customers of its own, or one of them is the job's customer. A job site always counts.
 elsif client is not null and (job_
   or exists(select 1 from public.client_geofences g where g.client_id=client and g.wialon_geofence_id=w.site)
   or ((to_ or from_) and not exists(select 1 from public.client_geofences g where g.wialon_geofence_id=w.site))) then
  activity:=case when job_ or to_ then 'Offloading' when from_ then 'Loading' else 'Offloading' end;
  method:=case when owner_ is not null then 'Job file owner' else 'Allocation' end;
 else
  client:=null;
  select count(*),(array_agg(g.client_id))[1] into links,only_ from public.client_geofences g
   join public.clients c on c.id=g.client_id and c.active where g.wialon_geofence_id=w.site;
  if links=1 then
   client:=only_; activity:='Offloading';
   method:=case when a.id is null then 'Only customer at site' else 'Only customer at site · not on the job · review' end;
  else
   method:=case when a.id is null then 'No assignment · review' else 'Customer not linked to this site · review' end;
  end if;
 end if;
 if client is not null then
  select coalesce(g.free_hours,c.free_hours),coalesce(t.stop_rule,'exit') into free_hours,stop_rule
   from public.clients c
   left join public.client_geofences g on g.client_id=c.id and g.wialon_geofence_id=w.site
   left join app.ct_terms t on t.client=c.id
   where c.id=client and c.active;
  if not found then client:=null; free_hours:=null; stop_rule:=null; method:='Customer inactive · review'; end if;
 end if;
 return next;
end $$;

-- Re-resolve the customer of the given visits. Used by the minute check and staff actions.
create or replace function app.ct_reattribute(ids uuid[]) returns void
language plpgsql security definer set search_path='' as $$
begin
 update app.ct_watch w set client=r.client,customer=c.name,free_hours=r.free_hours,stop_rule=coalesce(r.stop_rule,'exit'),
  line_id=r.line_id,job_file=r.job_file,auto_activity=r.activity,matched_by=r.method,
  warning=case when w.free_hours is distinct from r.free_hours then null else w.warning end
 from app.ct_watch x cross join lateral app.ct_attribute(x) r left join public.clients c on c.id=r.client
 where w.id=x.id and x.id=any(ids)
  and (w.client,w.free_hours,w.stop_rule,w.line_id,w.job_file,w.auto_activity,w.matched_by)
   is distinct from (r.client,r.free_hours,coalesce(r.stop_rule,'exit'),r.line_id,r.job_file,r.activity,r.method);
end $$;

revoke execute on function app.ct_place_sites(uuid),app.ct_attribute(app.ct_watch),app.ct_reattribute(uuid[]) from public,anon,authenticated;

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
 -- ct_30: the customer comes from the truck's job at arrival, not from the zone alone.
 perform app.ct_reattribute(array(select id from app.ct_watch where (departed is null or client is null) and arrived>now()-interval '90 days'));

 update app.ct_watch x set warning=least(x.free_hours,coalesce((select y.warning from app.ct_contract y where y.site=x.site),greatest(x.free_hours-4,x.free_hours*.75)))
 where x.departed is null and x.free_hours is not null and coalesce(x.activity,x.auto_activity,'')<>'Loading';
 -- ct_30: only offloading is charged.
 for visitrow in select * from app.ct_watch where departed is null and free_hours is not null and coalesce(activity,auto_activity,'')<>'Loading'
  and (case stop_rule when 'offload' then offload when 'paperwork' then paperwork end) is null
  and now()>=arrived+warning*interval '1 hour'
 loop
  update app.ct_followup set episode='visit/'||visitrow.id where visit_id=visitrow.id and episode is null;
  bound:=visitrow.arrived+visitrow.free_hours*interval '1 hour';
  perform app.ct_case(visitrow.truck,visitrow.base,'Customer delay','visit/'||visitrow.id,coalesce(visitrow.customer||' · ','')||visitrow.place||coalesce(' · '||visitrow.job_file,'')||' · free until '||to_char(bound at time zone 'Africa/Nairobi','DD Mon HH24:MI')||' EAT',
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
  -- ct_30: a site may serve several customers, each with its own hours here.
  update public.client_geofences set free_hours=(p->>'hours')::numeric where wialon_geofence_id=site_ and client_id=cid;
  if not found then insert into public.client_geofences(client_id,wialon_geofence_id,created_by,role,free_hours) values(cid,site_,auth.uid(),'site',(p->>'hours')::numeric);end if;
  insert into app.ct_terms values(cid,p->>'stop') on conflict(client) do update set stop_rule=excluded.stop_rule;
  insert into app.ct_contract values(site_,coalesce((p->>'warning')::numeric,greatest((p->>'hours')::numeric-4,(p->>'hours')::numeric*.75)))
   on conflict(site) do update set warning=excluded.warning;
  perform app.ct_reattribute(array(select id from app.ct_watch where site=site_ and departed is null));
  obj:=cid;
 elsif op='customer' then
  -- ct_30: an officer names the customer of one visit, or marks it as not a customer stop.
  select * into w from app.ct_watch where id=obj;
  if not found or not app.base_ok(w.base) or not app.ct_sees('delays') then raise exception 'Visit unavailable'; end if;
  cid:=nullif(p->>'client','')::uuid;
  if cid is not null and not exists(select 1 from public.clients where id=cid and active) then raise exception 'Choose an active customer';end if;
  insert into public.visit_decisions(truck_id,geofence_id,arrived_date,decision,client_id,note,decided_by,decided_at)
   values(w.truck,w.site,(w.arrived at time zone 'Africa/Nairobi')::date,case when cid is null then 'wrong' else 'client' end,cid,left(note,300),auth.uid(),now())
   on conflict(truck_id,geofence_id,arrived_date) do update set decision=excluded.decision,client_id=excluded.client_id,
    note=excluded.note,decided_by=excluded.decided_by,decided_at=excluded.decided_at;
  update app.ct_followup set closed=now(),updated=clock_timestamp(),episode=episode||'/'||id,detail=concat_ws(' · ',detail,'Closed: visit customer changed')
   where visit_id=obj and kind='Customer delay' and closed is null;
  perform app.ct_reattribute(array[obj]);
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
  'clients',case when delays then (select jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'stop',coalesce(t.stop_rule,'exit'))) from public.clients c left join app.ct_terms t on t.client=c.id where active) end);
end $$;

create or replace function public.ct_tracking_report(p_base text,p_day date) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare lo timestamptz:=app.ct_shift_start(p_day,'day'); hi timestamptz:=least(now(),lo+interval '1 day'); result jsonb;
begin
 if not app.ct_sees('reports') or not app.ct_sees('alerts') or not app.base_ok(p_base) or not app.can_read_date(p_day)
  or p_day is null or lo>=hi or not exists(select 1 from public.profiles where id=auth.uid() and active and not must_change_password)
  then raise exception 'Choose an accessible reporting day and base';end if;
 with moves as (
  select m.*,coalesce(m.file_created,(select min(o.created_at) from app.ct_followup x join public.ethos_sales_orders o on o.name=x.resolved_file where x.move_id=m.id and x.closed<=hi)) created
   from app.ct_movements m where base=p_base and started>=lo and started<hi and (stage is null or stage>0)
 ), visits as (
  select w.*,case stop_rule when 'offload' then offload when 'paperwork' then paperwork else departed end finish,
   coalesce(w.activity,w.auto_activity,'')='Loading' or coalesce(w.matched_by,'') like 'Officer: not%' uncharged
   from app.ct_watch w where base=p_base and app.ct_sees('delays') and arrived<hi and (departed is null or departed>=lo)
 ), totals as (
  select coalesce(customer,place,'Unmapped') customer_name,count(*) visits,
   round(avg(extract(epoch from least(finish,hi)-greatest(lo,arrived))/3600),2) avg_hours,
   sum(case when free_hours is not null and not uncharged then greatest(0,extract(epoch from least(finish,hi)-greatest(lo,arrived+free_hours*interval '1 hour'))/3600) end) excess,
   count(*) filter(where free_hours is null and not uncharged) unmapped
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

-- Live-only function (not in an earlier migration). ct_30: saving one customer's hours no longer
-- removes other customers from a shared site; open visits are re-resolved instead of forced.
create or replace function public.ct_customer_place(p jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare site_ bigint:=(p->>'site')::bigint; kind_ text:=p->>'kind'; cid uuid:=nullif(p->>'client','')::uuid; hours_ numeric:=nullif(p->>'hours','')::numeric;
 g public.gps_geofences%rowtype; was_client uuid; was_hours numeric; links int; changed boolean; open_ uuid[];
begin
 if not app.has_perm('users') or not exists(select 1 from public.profiles where id=auth.uid() and active and not must_change_password) then raise exception 'Administrator required'; end if;
 if kind_ is null or kind_ not in ('customer','loading','yard','border','other') then raise exception 'Choose what kind of place this is'; end if;
 if kind_<>'customer' and (cid is not null or hours_ is not null) then raise exception 'Only a customer place has a customer and free hours'; end if;
 if cid is null and hours_ is not null then raise exception 'Choose the customer before the free hours'; end if;
 if hours_ is not null and hours_ not between 0 and 240 then raise exception 'Free hours must be from 0 to 240'; end if;
 if cid is not null and not exists(select 1 from public.clients where id=cid and active) then raise exception 'Choose an active customer'; end if;
 -- The minute check of the trucks uses the same lock, so it never sees half a change.
 perform pg_advisory_xact_lock(hashtextextended('ct-monitor',0));
 perform pg_advisory_xact_lock(site_);
 select * into g from public.gps_geofences where wialon_id=site_ for update;
 if not found then raise exception 'This place is no longer in Wialon. Refresh the page'; end if;
 select count(*),(array_agg(client_id))[1],(array_agg(free_hours))[1] into links,was_client,was_hours from public.client_geofences where wialon_geofence_id=site_;
 if links<>1 then was_client:=null;was_hours:=null; end if;
 if p#>>'{seen,kind}' is distinct from g.site_type or nullif(p#>>'{seen,client}','')::uuid is distinct from was_client or nullif(p#>>'{seen,hours}','')::numeric is distinct from was_hours
 then raise exception 'This place was changed by someone else. Refresh the page and try again'; end if;
 -- ct_30: a shared site keeps its other customers; only the chosen customer's hours change.
 changed:=g.site_type<>kind_ or (cid is not null and not exists(select 1 from public.client_geofences x where x.wialon_geofence_id=site_ and x.client_id=cid and x.free_hours is not distinct from hours_))
  or (kind_<>'customer' and links>0);

 -- A type set by hand is locked, so the Wialon sync does not set it back from the name.
 update public.gps_geofences set site_type=kind_,type_locked=true,updated_at=now() where wialon_id=site_ and (site_type<>kind_ or not type_locked);
 if changed then
  if kind_<>'customer' then delete from public.client_geofences where wialon_geofence_id=site_; end if;
  if cid is not null then
   insert into public.client_geofences(client_id,wialon_geofence_id,created_by,role,free_hours) values(cid,site_,auth.uid(),'site',hours_)
   on conflict(client_id,wialon_geofence_id) do update set free_hours=excluded.free_hours;
  end if;
  -- The old warning time belonged to the old agreement; the usual warning applies again.
  delete from app.ct_contract where site=site_;
  update public.site_visits set site_type=kind_ where geofence_id=site_ and site_type<>kind_ and kind_<>'other' and (left_at is null or left_at>now()-interval '7 days');
  -- Trucks there now: close delay cases opened under the old answer. The next check opens one again if it is still due.
  update app.ct_followup f set closed=now(),updated=clock_timestamp(),episode=f.episode||'/'||f.id,detail=concat_ws(' · ',f.detail,'Closed: customer place changed')
   from app.ct_watch w where w.id=f.visit_id and w.site=site_ and w.departed is null and f.kind='Customer delay' and f.closed is null;
  if kind_='customer' then
   select array_agg(id) into open_ from app.ct_watch where site=site_ and departed is null;
   update app.ct_watch set warning=null where id=any(open_);
   perform app.ct_reattribute(open_);
  else
   update app.ct_watch set departed=now(),evidence=evidence||' · closed, not a customer place' where site=site_ and departed is null;
  end if;
  insert into app.ct_journal(object_id,kind,actor,note,details) values(coalesce(cid,was_client,auth.uid()),'customer place',auth.uid(),g.name,
   jsonb_build_object('site',site_,'before',jsonb_build_object('kind',g.site_type,'client',was_client,'hours',was_hours),'after',jsonb_build_object('kind',kind_,'client',cid,'hours',hours_)));
 end if;
 return jsonb_build_object('ok',true,'changed',changed);
end $$;

revoke execute on function public.ct_tracking_desk(),public.ct_track_action(jsonb),public.ct_customer_place(jsonb),public.ct_tracking_report(text,date) from public,anon;
grant execute on function public.ct_tracking_desk(),public.ct_track_action(jsonb),public.ct_customer_place(jsonb),public.ct_tracking_report(text,date) to authenticated;
notify pgrst,'reload schema';
