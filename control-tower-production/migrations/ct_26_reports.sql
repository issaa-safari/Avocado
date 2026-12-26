CREATE OR REPLACE FUNCTION app.ct_shift_end(d date, s text)
 RETURNS timestamp with time zone
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
 select ((d + case when s in ('3rd','Day') then 1 else 0 end) + case s when '1st' then time '15:30' when '2nd' then time '23:00' when '3rd' then time '06:00' else time '00:00' end) at time zone 'Africa/Nairobi'
$function$;
CREATE OR REPLACE FUNCTION public.ct_save_truck_report(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare d date:=(p->>'date')::date; b text:=p->>'base_id'; s text:=p->>'shift'; k uuid:=(p->>'truck_id')::uuid;
 h public.ct_shift_handover%rowtype; seen jsonb; trips numeric; road numeric; who uuid; at_ timestamptz;
begin
 if auth.uid() is null or not app.can_write_shift(b,d) or not app.shift_ok(b,s) or d>app.today() then raise exception 'Shift entry is not authorized'; end if;
 if jsonb_typeof(p#>'{seen,lines}') is distinct from 'object' then raise exception 'Reload the page before saving'; end if;
 perform pg_advisory_xact_lock(hashtextextended(b||d::text||s,0));
 select * into h from public.ct_shift_handover x where x.date=d and x.base_id=b and x.shift=s and x.truck_id=k;
 if h.reported_at is distinct from (p#>>'{seen,at}')::timestamptz or exists(
  select 1 from (select t.id,t.updated_at u from public.trip_lines t where t.date=d and t.base_id=b and t.shift=s and t.truck_id=k) t
  full join (select e.key::uuid id,e.value::timestamptz u from jsonb_each_text(p#>'{seen,lines}') e) c using(id) where t.u is distinct from c.u) then
  select coalesce(jsonb_object_agg(t.id,t.updated_at),'{}'),coalesce(sum(t.trips),0),count(*) filter(where t.on_road),max(t.updated_at),(array_agg(t.created_by order by t.created_at desc))[1]
   into seen,trips,road,at_,who from public.trip_lines t where t.date=d and t.base_id=b and t.shift=s and t.truck_id=k;
  return jsonb_build_object('ok',false,'changed',true,'message','This truck was saved by someone else while you were working on it.',
   'seen',jsonb_build_object('at',h.reported_at,'lines',seen),'state',h.state,'trips',trips,'on_road',road,'at',coalesce(greatest(h.reported_at,at_),now()),
   'by',(select q.full_name from public.profiles q where q.id=coalesce(h.reported_by,who)));
 end if;
 return public.ct_save_trip_lines_v3(p-'seen');
end $function$;
CREATE OR REPLACE FUNCTION public.ct_side_work_finish(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare w public.ct_side_work; d date:=(p->>'date')::date; s text:=p->>'shift'; o text:=p->>'outcome'; n int:=coalesce(nullif(p->>'trips','')::int,0);
 note text:=left(nullif(trim(p->>'note'),''),500); rep uuid; line uuid;
begin
 select * into w from public.ct_side_work x where x.id=(p->>'id')::uuid for update;
 if not found then raise exception 'Secondary work not found'; end if;
 perform app.ct_check_open_shift(w.base_id,d,s);
 if w.state<>'open' then raise exception 'This secondary work is already closed. Reload the page'; end if;
 if app.shift_key(d,s)<app.shift_key(w.started_date,w.started_shift) then raise exception 'It cannot finish before the shift it started in'; end if;
 perform pg_advisory_xact_lock(hashtextextended(w.base_id||d::text||s,0));
 if o='done' then
  if p->>'confirmed_offloaded' is distinct from 'true' then raise exception 'Confirm the secondary offloads first';end if;
  if n<1 or n>50 then raise exception 'Enter the completed trips (1 to 50)'; end if;
  insert into public.shift_reports(date,shift,base_id) values(d,s,w.base_id) on conflict(date,shift,base_id) do nothing;
  select r.id into rep from public.shift_reports r where r.date=d and r.shift=s and r.base_id=w.base_id;
  insert into public.trip_lines(shift_report_id,truck_id,allocation_truck_id,trips,remarks,created_at,activity_kind,activity_ethos_customer,activity_customer_name,activity_ethos_consignee,activity_job_file,activity_file_state,activity_route)
  values(rep,w.truck_id,w.allocation_truck_id,n,coalesce(note,w.remarks),clock_timestamp(),'secondary',w.ethos_customer,w.customer_name,w.ethos_consignee,w.job_file,w.file_state,w.route) returning id into line;
 elsif o='cancelled' then
  if note is null then raise exception 'Enter why the secondary work was cancelled'; end if;
 else raise exception 'Choose completed or cancelled'; end if;
 update public.ct_side_work x set state=o,finished_date=d,finished_shift=s,finished_note=note,trip_line_id=line,finished_at=now(),finished_by=auth.uid(),
  finished_by_name=(select q.full_name from public.profiles q where q.id=auth.uid()) where x.id=w.id;
 return jsonb_build_object('ok',true);
end $function$;

-- Legacy arrival-only screens must reload before crediting any delivery.
revoke execute on function public.ct_save_trip_lines_v3(jsonb), public.ct_mark_trip_arrived_v3(uuid,date,text,text) from public,anon,authenticated;
create table app.ct_offload_log(line_id uuid primary key, actual_at timestamptz not null, recorded_at timestamptz default now(), actor uuid);
revoke all on app.ct_offload_log from public,anon,authenticated;
create function public.ct_confirm_offload(p_line uuid,p_date date,p_base text,p_shift text,p_at timestamptz)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; started timestamptz;
begin
 perform app.ct_check_open_shift(p_base,p_date,p_shift);
 select app.ct_shift_start(coalesce(started_date,date),coalesce(started_shift,shift)) into started from public.trip_lines where id=p_line and base_id=p_base and on_road;
 if started is null or p_at is null or p_at>now() or p_at<started or p_at<app.ct_shift_start(p_date,p_shift) or p_at>=app.ct_shift_end(p_date,p_shift)
 then raise exception 'Offload time must be in the selected shift, after departure and no later than now'; end if;
 result:=public.ct_mark_trip_arrived_v3(p_line,p_date,p_base,p_shift);
 if (result->>'ok')::boolean then
  insert into app.ct_offload_log(line_id,actual_at,actor) values(p_line,p_at,auth.uid());
 end if;
 return result;
end $$;
revoke execute on function public.ct_confirm_offload(uuid,date,text,text,timestamptz) from public,anon;
grant execute on function public.ct_confirm_offload(uuid,date,text,text,timestamptz) to authenticated;
CREATE OR REPLACE FUNCTION app.ct_internal_context(p_base text, p_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin

 return jsonb_build_object(
 'open_work',coalesce((select jsonb_agg(to_jsonb(q) order by q.since,q.plate) from (
   select distinct on(u.truck_id) u.line_id,u.truck_id,t.plate,u.date,u.slot,u.state,u.state_at,u.remarks,
    min(u.date) over(partition by u.truck_id) since,count(*) over(partition by u.truck_id) lines,bool_or(u.on_road) over(partition by u.truck_id) on_road,
    coalesce(j.ethos_customer_name,j.ethos_customer,c.name) customer,j.ethos_consignee consignee,pf.name from_place,pt.name to_place,a.job_file,dr.full_name driver,
    exists(select 1 from public.allocation_trucks n where n.truck_id=u.truck_id and n.date=p_date and n.status='active') planned
   from app.ct_unfinished_lines(p_base,p_date) u join public.trucks t on t.id=u.truck_id
   join public.allocation_trucks a on a.id=u.line_id join public.allocation_jobs j on j.id=a.job_id
   left join public.clients c on c.id=j.client_id left join public.places pf on pf.id=j.from_place_id left join public.places pt on pt.id=j.to_place_id left join public.drivers dr on dr.id=a.driver_id
   order by u.truck_id,u.date desc,u.line_id) q),'[]'::jsonb),
 'side_work',coalesce((select jsonb_agg((to_jsonb(w)-'created_by'-'finished_by')||jsonb_build_object('plate',t.plate) order by w.created_at) from public.ct_side_work w join public.trucks t on t.id=w.truck_id
   where w.base_id=p_base and w.started_date<=p_date and (w.state='open' or w.finished_date>=p_date)),'[]'::jsonb),
 'receipts',coalesce((select jsonb_agg(to_jsonb(r)-'confirmed_by') from public.ct_handover_receipt r where r.base_id=p_base and r.date=p_date),'[]'::jsonb));
end $function$;
revoke execute on function app.ct_internal_context(text,date) from public,anon,authenticated;
CREATE OR REPLACE FUNCTION app.ct_daily_build(b text, d date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r jsonb; slots text[]:=case when app.base_has_shifts(b) then array['1st','2nd','3rd'] else array['Day'] end;
begin
 -- Older entries may carry another shift name. They still count.
 slots:=slots||array(select distinct t.shift from public.trip_lines t where t.base_id=b and t.date=d and t.shift<>all(slots) order by 1);
 with s as (
  select x.shift,x.ord,app.ct_shift_start(d,x.shift) starts,
   case x.shift when '1st' then app.ct_shift_start(d,'2nd') when '2nd' then app.ct_shift_start(d,'3rd') when '3rd' then app.ct_shift_start(d+1,'1st') else app.ct_shift_end(d,'Day') end ends,
   now()>=app.ct_shift_start(d,x.shift) started,now()>=app.ct_shift_end(d,x.shift) ended,c.closed_at,c.closed_by_name,c.reopened_at,c.reopened_by_name,c.reopen_reason
  from unnest(slots) with ordinality x(shift,ord) left join public.shift_reports c on c.date=d and c.base_id=b and c.shift=x.shift
 ), entry as materialized (
  select t.id,t.shift,t.truck_id,k.plate,t.activity_kind kind,coalesce(t.trips,0) trips,t.units,t.unit_type,t.weight_t,t.container_no,t.dn_or_gate_pass slip,t.nil_reason,t.on_road,t.remarks,
   case when t.activity_kind='secondary' then coalesce(t.activity_customer_name,t.activity_ethos_customer,'—') else coalesce(j.ethos_customer_name,j.ethos_customer,c.name,'Unassigned') end customer,
   case when t.activity_kind='secondary' then coalesce(t.activity_ethos_consignee,'—') else coalesce(j.ethos_consignee,'—') end consignee,
   case when t.activity_kind='secondary' then t.activity_job_file else a.job_file end job_file
  from public.trip_lines t join public.trucks k on k.id=t.truck_id left join public.allocation_trucks a on a.id=t.allocation_truck_id
  left join public.allocation_jobs j on j.id=a.job_id left join public.clients c on c.id=j.client_id
  where t.base_id=b and t.date=d
 ), work as materialized (
  -- A delivery note matches only on the slip digits, the same truck and a close date. Never on digits alone.
  select e.*,(select n.name from public.ethos_delivery_notes n where n.truck_id=e.truck_id and n.docstatus=1 and not coalesce(n.is_return,false) and n.posting_date between d-1 and d+7
    and length(regexp_replace(e.slip,'\D','','g'))>=3 and exists(select 1 from unnest(n.slips) x where regexp_replace(x,'\D','','g')=regexp_replace(e.slip,'\D','','g')) order by n.posting_date,n.name limit 1) delivery_note
  from entry e where not e.on_road and e.trips>0
 ), answered as (
  select e.shift,e.truck_id,sum(e.trips) filter(where not e.on_road) trips,sum(e.units) filter(where e.unit_type='containers' and not e.on_road) containers,
   bool_or(e.on_road) road,max(e.nil_reason) filter(where e.trips=0 and not e.on_road) nil_reason,bool_or(e.trips=0 and not e.on_road) nil,
   string_agg(distinct e.customer,', ') filter(where e.trips>0 and not e.on_road) customers,
   string_agg(concat_ws(':',e.kind,e.customer,e.consignee,e.trips,e.units,e.unit_type,e.weight_t),';' order by e.kind,e.customer,e.consignee,e.trips,e.units,e.unit_type,e.weight_t) filter(where e.trips>0 and not e.on_road) detail
  from entry e group by 1,2
 ), rows as materialized (
  select s.shift,s.ord,s.ended,e.truck_id,k.plate,dr.full_name driver,coalesce(j.ethos_customer_name,j.ethos_customer,c.name) customer,j.ethos_consignee consignee,a.job_file,
   coalesce(w.trips,0) trips,w.containers,w.nil_reason,w.customers,h.state,h.remarks,
   case when w.trips>0 then 'trips' when w.road or exists(select 1 from public.trip_lines t where t.truck_id=e.truck_id and t.started_date is not null and app.shift_key(t.started_date,t.started_shift)<=app.shift_key(d,s.shift) and (t.on_road or app.shift_key(t.date,t.shift)>app.shift_key(d,s.shift))) then 'road'
    when w.nil then 'nil' when h.state is not null then 'status' else 'missing' end answer,
   w.detail,k.wialon_unit_id is not null tracker,
   (select round(sum(g.km),1) from public.gps_trips g where g.truck_id=e.truck_id and g.started_at>=s.starts and g.started_at<s.ends) km
  from s cross join lateral app.ct_shift_expected(d,b,s.shift) e join public.trucks k on k.id=e.truck_id
  left join answered w on w.shift=s.shift and w.truck_id=e.truck_id
  left join public.ct_shift_handover h on h.date=d and h.base_id=b and h.shift=s.shift and h.truck_id=e.truck_id
  left join public.allocation_trucks a on a.id=e.allocation_truck_id left join public.allocation_jobs j on j.id=a.job_id left join public.clients c on c.id=j.client_id left join public.drivers dr on dr.id=a.driver_id
  where s.started
 ), keyed as (
  select r.*,docs.proof,concat_ws('|',r.answer,r.detail,r.job_file,docs.proof,case r.answer when 'nil' then r.nil_reason when 'status' then r.state end) key from rows r
   cross join lateral (select string_agg(concat_ws(' / ',coalesce(w.job_file,'—'),coalesce(w.slip,'—'),coalesce(w.delivery_note,'unmatched'),w.container_no,w.trips),', ' order by w.id) proof
     from work w where w.shift=r.shift and w.truck_id=r.truck_id) docs
 ), open_work as (select app.ct_internal_context(b,d)->'open_work' list)
 select jsonb_build_object('base_id',b,'date',d,'generated_at',now(),
  'shifts',(select jsonb_agg((to_jsonb(s)-'ord'-'starts'-'ends')||jsonb_build_object('expected',(select count(*) from rows r where r.shift=s.shift),'missing',(select count(*) from rows r where r.shift=s.shift and r.answer='missing'),
    'trips',(select coalesce(sum(w.trips),0) from work w where w.shift=s.shift),'containers',(select coalesce(sum(w.units),0) from work w where w.shift=s.shift and w.unit_type='containers')) order by s.ord) from s),
  'rows',coalesce((select jsonb_agg(to_jsonb(k)-'ord'-'detail' order by k.ord,k.plate) from keyed k),'[]'),
  'work',coalesce((select jsonb_agg(to_jsonb(w)-'on_road'-'nil_reason' order by s.ord,w.plate,w.id) from work w join s on s.shift=w.shift),'[]'),
  'clients',coalesce((select jsonb_agg(to_jsonb(q) order by q.trips desc,q.customer,q.consignee) from (select customer,consignee,kind,sum(trips) trips,count(distinct truck_id) trucks,sum(units) filter(where unit_type='containers') containers from work group by 1,2,3) q),'[]'),
  'departures',coalesce((select jsonb_agg(jsonb_build_object('truck',t.plate,'started',m.started,'finding',m.finding,'file',m.file,'km',m.km) order by m.started)
   from app.ct_movements m join public.trucks t on t.id=m.truck where m.base=b and m.started>=(select min(starts) from s) and m.started<(select max(ends) from s)),'[]'::jsonb),
  'unfinished',(select list from open_work),
  'totals',(select jsonb_build_object('trips',coalesce(sum(w.trips),0),'main_trips',coalesce(sum(w.trips) filter(where w.kind='primary'),0),'side_trips',coalesce(sum(w.trips) filter(where w.kind='secondary'),0),
    'closed_trips',coalesce(sum(w.trips) filter(where s.closed_at is not null),0),'matched_trips',coalesce(sum(w.trips) filter(where w.delivery_note is not null),0),
    'trucks',count(distinct w.truck_id),'containers',coalesce(sum(w.units) filter(where w.unit_type='containers'),0),'coils',coalesce(sum(w.units) filter(where w.unit_type='coils'),0),'bags',coalesce(sum(w.units) filter(where w.unit_type='bags'),0),'tonnes',coalesce(sum(w.weight_t),0)) from work w join s on s.shift=w.shift)
   ||(select jsonb_build_object('expected',count(*),'answered',count(*) filter(where answer<>'missing'),'missing',count(*) filter(where answer='missing' and ended),'waiting',count(*) filter(where answer='missing' and not ended),
    'missing_moved',count(*) filter(where answer='missing' and ended and km>=2),'nil',count(*) filter(where answer='nil'),'road',count(*) filter(where answer='road')) from rows)
   ||jsonb_build_object('unfinished',(select jsonb_array_length(list) from open_work)),
  'fingerprint',(select md5(coalesce(string_agg(concat_ws('~',k.shift,k.truck_id,k.key),'#' order by k.shift,k.truck_id),'')) from keyed k)) into r;
 return r;
end $function$;
CREATE OR REPLACE FUNCTION app.ct_daily_changes(was jsonb, now_ jsonb)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
 with a as (select x from jsonb_array_elements(was->'rows') x), b as (select x from jsonb_array_elements(now_->'rows') x)
 select coalesce(jsonb_agg(jsonb_build_object('shift',coalesce(b.x,a.x)->>'shift','plate',coalesce(b.x,a.x)->>'plate',
  'was',(select jsonb_object_agg(k,a.x->k) from unnest(array['answer','trips','containers','nil_reason','state','customers','proof','job_file']) k where a.x is not null),
  'now',(select jsonb_object_agg(k,b.x->k) from unnest(array['answer','trips','containers','nil_reason','state','customers','proof','job_file']) k where b.x is not null),
  'reopened_by',z->>'reopened_by_name','reopen_reason',z->>'reopen_reason') order by coalesce(b.x,a.x)->>'shift',coalesce(b.x,a.x)->>'plate'),'[]')
 from a full join b on a.x->>'shift'=b.x->>'shift' and a.x->>'truck_id'=b.x->>'truck_id'
 left join lateral (select y z from jsonb_array_elements(now_->'shifts') y where y->>'shift'=coalesce(b.x,a.x)->>'shift') q on true
 where a.x->>'key' is distinct from b.x->>'key'
$function$;
CREATE OR REPLACE FUNCTION public.ct_daily_report(p_base text, p_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r jsonb; v jsonb;
begin
 if not app.ct_can_read_daily(p_base,p_date) then raise exception 'Not authorized'; end if;
 r:=app.ct_daily_build(p_base,p_date);
 select coalesce(jsonb_agg(to_jsonb(x)-'signed_by' order by x.version desc),'[]') into v from public.ct_daily_report_version x where x.base_id=p_base and x.date=p_date;
 return jsonb_build_object('live',r,'morning',(select jsonb_build_object('issued',issued,'report',report) from app.ct_morning where base=p_base and day=p_date),'versions',v,'changes',case when jsonb_array_length(v)>0 then app.ct_daily_changes(v->0->'report',r) else '[]'::jsonb end,
  'blockers',to_jsonb(app.ct_daily_blockers(r)),'can_sign',app.can_reopen_shift(p_base,p_date));
end $function$;

revoke execute on function app.ct_daily_build(text,date) from public,anon,authenticated;
create function app.ct_publish_preliminary() returns void language sql security definer set search_path='' as $$
 insert into app.ct_morning(base,day,report)
 select id,app.today()-1,app.ct_daily_build(id,app.today()-1) from public.bases where active
 on conflict do nothing
$$;
revoke execute on function app.ct_publish_preliminary() from public,anon,authenticated;
select cron.schedule('ct-track-departures','* * * * *','select app.ct_monitor()');
select cron.schedule('ct-morning-report','0 4 * * *','select app.ct_publish_preliminary()');
notify pgrst, 'reload schema';
