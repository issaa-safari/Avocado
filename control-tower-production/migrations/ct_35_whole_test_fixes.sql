-- Jobs and trucks of one saved plan got the same time, so they came back in a random order.
-- Each row now takes the time it is written, and the plan keeps the order it was entered in.
alter table public.allocation_jobs alter column created_at set default clock_timestamp();
alter table public.allocation_trucks alter column created_at set default clock_timestamp();

-- Confirming a job file always failed: the free text went into a column that takes only fixed words.
do $$ declare s text:=pg_get_functiondef('public.ct_track_action(jsonb)'::regprocedure); mark text:='allocation_truck_id,kind,detail,reason,created_by,by_name)'; begin
 if position(mark in s)=0 or position('''Tracking confirmed ''||file_' in s)=0 then raise exception 'ct_track_action is not the expected version'; end if;
 execute replace(s,mark,'allocation_truck_id,kind,detail,note,created_by,by_name)');
end $$;

-- A parked tracker sleeps, and Wialon then ends the visit at its last message. The truck has not left:
-- its last position is still inside and it has not driven since. The customer clock keeps running.
do $$ declare s text:=pg_get_functiondef('app.ct_monitor()'::regprocedure);
 q text:='(s.ongoing or s.left_at>now()-interval ''7 days'')'||chr(10)||' loop'||chr(10); est text:='when w.evidence like ''%(estimate)'' then'; i int; a text; b text; begin
 i:=position(q in s);
 if i=0 or position('bound timestamptz;' in s)=0 then raise exception 'ct_monitor is not the expected version'; end if;
 a:=left(s,i-1);b:=substr(s,i+length(q));
 if position('departed=coalesce(w.departed,v.left_at)' in b)=0 or position('''Wialon arrival'',v.left_at)' in b)=0
  or position('w.arrived<=coalesce(v.left_at,now())' in b)=0 or position(est in b)=0 then raise exception 'ct_monitor is not the expected version'; end if;
 a:=replace(a,'bound timestamptz;','bound timestamptz; left_ timestamptz;');
 b:=replace(replace(b,'departed=coalesce(w.departed,v.left_at)','departed=coalesce(w.departed,left_)'),'''Wialon arrival'',v.left_at)','''Wialon arrival'',left_)');
 b:=replace(b,'w.arrived<=coalesce(v.left_at,now())','w.arrived<=coalesce(left_,now())');
 b:=replace(b,est,'when w.evidence like ''%(estimate)'' and not exists(select 1 from app.ct_watch o where o.truck=w.truck and o.site=w.site and o.arrived=v.arrived_at) then');
 execute a||'(s.ongoing or s.left_at>now()-interval ''7 days'') order by s.arrived_at'||chr(10)||' loop'||chr(10)
  ||'  left_:=case when v.ongoing or (exists(select 1 from public.gps_last_position x join public.gps_geofences g on g.wialon_id=v.geofence_id where x.truck_id=v.truck_id and app.ct_inside(g,x.lat,x.lon))'||chr(10)
  ||'   and not exists(select 1 from public.gps_trips z where z.truck_id=v.truck_id and z.started_at>=v.left_at-interval ''10 minutes'' and z.km>=1)) then null else v.left_at end;'||chr(10)||b;
end $$;

-- Stays already cut in two by a sleeping tracker become one again, from the first arrival.
do $$ declare r record; begin
 for r in select a.id first_id,b.* from app.ct_watch a join app.ct_watch b on b.truck=a.truck and b.site=a.site and b.departed is null and b.evidence like '%(estimate)' and b.arrived>a.departed
   join public.site_visits v on v.truck_id=a.truck and v.geofence_id=a.site and v.arrived_at=a.arrived and v.left_at=a.departed
   join public.gps_geofences g on g.wialon_id=a.site join public.gps_last_position x on x.truck_id=a.truck and app.ct_inside(g,x.lat,x.lon)
  where not exists(select 1 from public.gps_trips z where z.truck_id=a.truck and z.started_at>=a.departed-interval '10 minutes' and z.km>=1)
   and not exists(select 1 from app.ct_watch m where m.truck=a.truck and m.site=a.site and m.arrived>a.arrived and m.arrived<b.arrived)
 loop
  update app.ct_followup set visit_id=r.first_id where visit_id=r.id;
  delete from app.ct_watch where id=r.id;
  update app.ct_watch set departed=null,outside_since=null,exit_fix=null,last_inside=r.last_inside,offload=coalesce(offload,r.offload),paperwork=coalesce(paperwork,r.paperwork),
   activity=coalesce(activity,r.activity),entry_fix=coalesce(entry_fix,r.entry_fix) where id=r.first_id;
 end loop;
end $$;
