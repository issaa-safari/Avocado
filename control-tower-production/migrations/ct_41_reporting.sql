-- Keep the original roster, access checks, signed versions and movement evidence.
-- A historical opening uses the handover before that operating day.
do $patch$
declare
 u text:=pg_get_functiondef('app.ct_unfinished_lines(text,date)'::regprocedure);
 r text:=pg_get_functiondef('app.ct_daily_build(text,date)'::regprocedure);
 c text:=pg_get_functiondef('app.ct_coverage(uuid,timestamptz)'::regprocedure);
begin
 if strpos(u,'x.date>=a.date')=0 or strpos(u,'t.allocation_truck_id=a.id and t.on_road')=0
 or strpos(r,$s$'road',count(*) filter(where answer='road')$s$)=0
 or strpos(c,'if line is null then')=0 or strpos(c,'n.reported_at>h.reported_at')=0 then
  raise exception 'Review upstream reporting definitions before applying';
 end if;
 u:=replace(u,'x.date>=a.date','x.date>=a.date and x.date<before');
 u:=replace(u,'t.allocation_truck_id=a.id and t.on_road',
  't.allocation_truck_id=a.id and t.started_date<before and (t.on_road or t.date>=before)');
 u:=replace(u,'t.allocation_truck_id=a.id and t.activity_kind','t.allocation_truck_id=a.id and t.date<before and t.activity_kind');
 -- Retain jobs resolved on a later day in historical views, never in today's available pool.
 u:=replace(u,$s$a.status='active' and a.finished_at is null$s$,
  $s$((a.status='active' and a.finished_at is null) or exists(select from app.ct_resolution cr where cr.line=a.id and cr.day>before))$s$);
 execute u;
 r:=replace(r,$s$'road',count(*) filter(where answer='road')$s$,
  $s$'road',count(distinct truck_id) filter(where answer='road'),'road_shifts',count(*) filter(where answer='road')$s$);
 r:=replace(r,'t.truck_id=e.truck_id and t.started_date','t.truck_id=e.truck_id and t.base_id=b and t.started_date');
 execute r;
 -- Imports may stamp several shifts at the same instant. Use operating sequence
 -- for ties and never apply a handover entered after departure.
 c:=replace(c,'n.reported_at>h.reported_at and n.reported_at<=ts',
  'app.shift_key(n.date,n.shift)>app.shift_key(h.date,h.shift) and n.reported_at<=ts and app.ct_shift_start(n.date,n.shift)<=ts');
 c:=replace(c,'h.reported_at<=ts and h.state','h.reported_at<=ts and app.ct_shift_start(h.date,h.shift)<=ts and h.state');
 -- A standing assignment explains why a truck is on the board but does not
 -- authorise a new departure. Keep the review and the original evidence.
 c:=replace(c,$s$ if line is null then
  select min(t.so_name)$s$,$s$ if line is null then
  select t.id,t.base_id,case when t.updated_at<=ts then t.job_file end into line,base_,ref
  from public.ct_shift_handover h join public.allocation_trucks t on t.id=h.allocation_truck_id
  join public.allocation_jobs j on j.id=t.job_id
  left join public.statuses st on st.id=coalesce(t.truck_status_id,j.status_id)
  where h.truck_id=k and t.truck_id=k and h.base_id=t.base_id and t.status='active' and t.finished_at is null
   and coalesce(st.name,'') not in ('Cancelled','Replaced','Back in Yard','Completed')
   and app.ct_shift_start(t.date,case when t.slot='day' and app.base_has_shifts(t.base_id) then '1st' else t.slot end)<=ts
   and t.created_at<=ts and h.reported_at<=ts and app.ct_shift_start(h.date,h.shift)<=ts
   and h.state in ('standby','waiting_load','waiting_job','waiting_fuel','gatepass','breakdown','empty_return')
   and not exists(select from public.ct_shift_handover n where n.truck_id=k and n.reported_at<=ts
     and app.ct_shift_start(n.date,n.shift)<=ts and app.shift_key(n.date,n.shift)>app.shift_key(h.date,h.shift))
  limit 1;
  if line is not null then issue:='Movement pending dispatch review';return next;return;end if;
  select min(t.so_name)$s$);
 if strpos(c,'Movement pending dispatch review')=0 then raise exception 'Unexpected coverage definition';end if;
 execute c;
 c:=pg_get_functiondef('public.ct_tracking_report(text,date)'::regprocedure);
 if strpos(c,$s$'Moving trucks',count(distinct truck)$s$)=0 then raise exception 'Unexpected tracking report';end if;
 execute replace(c,$s$'Moving trucks',count(distinct truck)$s$,
  $s$'Moving trucks',count(distinct truck),'Departures pending dispatch review',count(*) filter(where finding='Movement pending dispatch review'),'Overlapping assignments',count(*) filter(where finding='Overlapping assignments')$s$);
end $patch$;
