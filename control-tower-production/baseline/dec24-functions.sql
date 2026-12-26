-- Reference snapshot for the hosted release. Not a migration. Requires existing tables, grants and dependencies.
CREATE OR REPLACE FUNCTION app.ct_can_read_daily(b text, d date)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select app.base_ok(b) and app.can_read_date(d) and app.ct_sees('daily') and (app.has_perm('reports') or app.has_perm('dashboard') or app.has_perm('history') or app.has_perm('users'))
$function$
;

CREATE OR REPLACE FUNCTION app.ct_check_open_shift(b text, d date, s text)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if auth.uid() is null or d is null or not app.can_write_shift(b,d) or not app.shift_ok(b,s) or d>app.today() then raise exception 'Shift entry is not authorized'; end if;
 if app.base_has_shifts(b) and (s not in ('1st','2nd','3rd') or now()<app.ct_shift_start(d,s)) then raise exception 'This shift has not started (East Africa Time)'; end if;
 if exists(select 1 from public.shift_reports r where r.date=d and r.base_id=b and r.shift=s and r.closed_at is not null) then raise exception 'This shift is closed. Reopen it first'; end if;
end $function$
;

CREATE OR REPLACE FUNCTION app.ct_consignee_choices()
 RETURNS TABLE(id text, name text)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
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
$function$
;

CREATE OR REPLACE FUNCTION app.ct_daily_blockers(r jsonb)
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
 select array_remove(array[
  case when jsonb_array_length(r->'rows')=0 then 'No truck was allocated or reported on this day.' end,
  case when exists(select 1 from jsonb_array_elements(r->'shifts') s where s->>'shift' in ('1st','2nd','3rd','Day') and not (s->>'ended')::boolean) then 'The day has not ended yet.' end,
  (select 'Close first: '||string_agg(case s->>'shift' when 'Day' then 'the whole-day report' else (s->>'shift')||' shift' end,', ')||'.' from jsonb_array_elements(r->'shifts') s where (s->>'expected')::int>0 and (s->>'ended')::boolean and s->>'closed_at' is null)
 ],null)
$function$
;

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
  select r.*,concat_ws('|',r.answer,r.detail,case r.answer when 'nil' then r.nil_reason when 'status' then r.state end) key from rows r
 ), open_work as (select public.ct_continuity_context(b,d)->'open_work' list)
 select jsonb_build_object('base_id',b,'date',d,'generated_at',now(),
  'shifts',(select jsonb_agg((to_jsonb(s)-'ord'-'starts'-'ends')||jsonb_build_object('expected',(select count(*) from rows r where r.shift=s.shift),'missing',(select count(*) from rows r where r.shift=s.shift and r.answer='missing'),
    'trips',(select coalesce(sum(w.trips),0) from work w where w.shift=s.shift),'containers',(select coalesce(sum(w.units),0) from work w where w.shift=s.shift and w.unit_type='containers')) order by s.ord) from s),
  'rows',coalesce((select jsonb_agg(to_jsonb(k)-'ord'-'detail' order by k.ord,k.plate) from keyed k),'[]'),
  'work',coalesce((select jsonb_agg(to_jsonb(w)-'on_road'-'nil_reason' order by s.ord,w.plate,w.id) from work w join s on s.shift=w.shift),'[]'),
  'clients',coalesce((select jsonb_agg(to_jsonb(q) order by q.trips desc,q.customer,q.consignee) from (select customer,consignee,kind,sum(trips) trips,count(distinct truck_id) trucks,sum(units) filter(where unit_type='containers') containers from work group by 1,2,3) q),'[]'),
  'unfinished',(select list from open_work),
  'totals',(select jsonb_build_object('trips',coalesce(sum(w.trips),0),'main_trips',coalesce(sum(w.trips) filter(where w.kind='primary'),0),'side_trips',coalesce(sum(w.trips) filter(where w.kind='secondary'),0),
    'closed_trips',coalesce(sum(w.trips) filter(where s.closed_at is not null),0),'matched_trips',coalesce(sum(w.trips) filter(where w.delivery_note is not null),0),
    'trucks',count(distinct w.truck_id),'containers',coalesce(sum(w.units) filter(where w.unit_type='containers'),0),'coils',coalesce(sum(w.units) filter(where w.unit_type='coils'),0),'bags',coalesce(sum(w.units) filter(where w.unit_type='bags'),0),'tonnes',coalesce(sum(w.weight_t),0)) from work w join s on s.shift=w.shift)
   ||(select jsonb_build_object('expected',count(*),'answered',count(*) filter(where answer<>'missing'),'missing',count(*) filter(where answer='missing' and ended),'waiting',count(*) filter(where answer='missing' and not ended),
    'missing_moved',count(*) filter(where answer='missing' and ended and km>=2),'nil',count(*) filter(where answer='nil'),'road',count(*) filter(where answer='road')) from rows)
   ||jsonb_build_object('unfinished',(select jsonb_array_length(list) from open_work)),
  'fingerprint',(select md5(coalesce(string_agg(concat_ws('~',k.shift,k.truck_id,k.key),'#' order by k.shift,k.truck_id),'')) from keyed k)) into r;
 return r;
end $function$
;

CREATE OR REPLACE FUNCTION app.ct_daily_changes(was jsonb, now_ jsonb)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
 with a as (select x from jsonb_array_elements(was->'rows') x), b as (select x from jsonb_array_elements(now_->'rows') x)
 select coalesce(jsonb_agg(jsonb_build_object('shift',coalesce(b.x,a.x)->>'shift','plate',coalesce(b.x,a.x)->>'plate',
  'was',(select jsonb_object_agg(k,a.x->k) from unnest(array['answer','trips','containers','nil_reason','state','customers']) k where a.x is not null),
  'now',(select jsonb_object_agg(k,b.x->k) from unnest(array['answer','trips','containers','nil_reason','state','customers']) k where b.x is not null),
  'reopened_by',z->>'reopened_by_name','reopen_reason',z->>'reopen_reason') order by coalesce(b.x,a.x)->>'shift',coalesce(b.x,a.x)->>'plate'),'[]')
 from a full join b on a.x->>'shift'=b.x->>'shift' and a.x->>'truck_id'=b.x->>'truck_id'
 left join lateral (select y z from jsonb_array_elements(now_->'shifts') y where y->>'shift'=coalesce(b.x,a.x)->>'shift') q on true
 where a.x->>'key' is distinct from b.x->>'key'
$function$
;

CREATE OR REPLACE FUNCTION app.ct_handover_carry(d date, b text, s text)
 RETURNS SETOF ct_shift_handover
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select h.* from (
  select distinct on (h.truck_id) h.* from public.ct_shift_handover h
  where app.shift_key(h.date,h.shift)<app.shift_key(d,s)
  order by h.truck_id,app.shift_key(h.date,h.shift) desc,h.reported_at desc
 ) h where h.base_id=b and h.state<>'available'
 and not exists(select 1 from public.allocation_trucks a where a.truck_id=h.truck_id and a.date=d and a.base_id<>b and a.status='active')
 -- Work finished, cancelled or handed to another truck since the handover no longer carries.
 and not exists(select 1 from public.allocation_trucks a where a.id=h.allocation_truck_id and a.finished_at>=h.reported_at and a.moved_to_line is null)
$function$
;

CREATE OR REPLACE FUNCTION app.ct_open_job_files()
 RETURNS SETOF ethos_sales_orders
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select o.* from public.ethos_sales_orders o
 join public.ct_erp_companies c on c.company=o.company and c.enabled
 where o.source_system='ethos-apft' and o.docstatus=1 and o.diesel_sale is false
 and coalesce(o.status,'') not in ('Closed','Cancelled','Completed')
 and coalesce(o.delivery_status,'')<>'Fully Delivered' and coalesce(o.per_delivered,0)<100
 and app.job_file_current(o.name)=o.name
$function$
;

CREATE OR REPLACE FUNCTION app.ct_resolve_operational_party(p_name text, p_customer text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
end $function$
;

CREATE OR REPLACE FUNCTION app.ct_sees(p_page text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select coalesce((select p.active and case
   when p.pages is not null then p_page=any(p.pages)
   when p_page in ('map','jobs') then p.permissions && array['dashboard','allocation.view']
   when p_page in ('delays','alerts') then 'dashboard'=any(p.permissions)
   when p_page in ('daily','reports') then p.permissions && array['reports','dashboard','history','users']
   else true end
  from public.profiles p where p.id=(select auth.uid())),false)
$function$
;

CREATE OR REPLACE FUNCTION app.ct_sees_tracking()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select app.ct_sees('map') or app.ct_sees('jobs') or app.ct_sees('delays') or app.ct_sees('alerts')
$function$
;

CREATE OR REPLACE FUNCTION app.ct_shift_end(d date, s text)
 RETURNS timestamp with time zone
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
 select ((d + case when s in ('3rd','Day') then 1 else 0 end) + case s when '1st' then time '15:00' when '2nd' then time '23:00' when '3rd' then time '05:30' else time '00:00' end) at time zone 'Africa/Nairobi'
$function$
;

CREATE OR REPLACE FUNCTION app.ct_shift_expected(d date, b text, s text)
 RETURNS TABLE(truck_id uuid, allocation_truck_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 with previous as (
  select distinct on(h.truck_id) h.truck_id,h.state from public.ct_shift_handover h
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
  union all select w.truck_id,w.allocation_truck_id,2 from public.ct_side_work w
    where w.base_id=b and app.shift_key(w.started_date,w.started_shift)<=app.shift_key(d,s)
    and (w.state='open' or app.shift_key(w.finished_date,w.finished_shift)>=app.shift_key(d,s))
  union all select t.truck_id,t.allocation_truck_id,3 from public.trip_lines t
    where t.base_id=b and ((t.date=d and t.shift=s) or (t.on_road and app.shift_key(t.started_date,t.started_shift)<app.shift_key(d,s)))
  union all select h.truck_id,h.allocation_truck_id,4 from public.ct_shift_handover h where h.date=d and h.base_id=b and h.shift=s
 )
 select distinct on(c.truck_id) c.truck_id,c.id from combined c order by c.truck_id,c.priority
$function$
;

CREATE OR REPLACE FUNCTION app.ct_shift_start(d date, s text)
 RETURNS timestamp with time zone
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
 select (d + case s when '1st' then time '06:00' when '2nd' then time '15:30' when '3rd' then time '23:00' else time '00:00' end) at time zone 'Africa/Nairobi'
$function$
;

CREATE OR REPLACE FUNCTION app.ct_side_work_blocks_release()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if new.state='available' and exists(select 1 from public.ct_side_work w where w.truck_id=new.truck_id and w.state='open'
  and app.shift_key(w.started_date,w.started_shift)<=app.shift_key(new.date,new.shift)) then
  raise exception 'Secondary work is still open. Finish or cancel it before making the truck available';
 end if;
 return new;
end $function$
;

CREATE OR REPLACE FUNCTION app.ct_signed_report_is_final()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin raise exception 'A signed report cannot be changed. Sign a corrected version instead'; end $function$
;

CREATE OR REPLACE FUNCTION app.ct_unfinished_lines(b text, before date)
 RETURNS TABLE(line_id uuid, truck_id uuid, date date, slot text, job_id uuid, state text, state_at timestamp with time zone, remarks text, on_road boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select a.id,a.truck_id,a.date,a.slot,a.job_id,h.state,h.reported_at,h.remarks,road.yes
 from public.allocation_trucks a join public.allocation_jobs j on j.id=a.job_id
 left join public.job_types jt on jt.id=j.job_type_id
 left join public.statuses js on js.id=j.status_id left join public.statuses ts on ts.id=a.truck_status_id
 left join lateral (select x.state,x.reported_at,x.remarks from public.ct_shift_handover x where x.truck_id=a.truck_id and x.date>=a.date
  order by app.shift_key(x.date,x.shift) desc,x.reported_at desc limit 1) h on true
 cross join lateral (select exists(select 1 from public.trip_lines t where t.allocation_truck_id=a.id and t.on_road) yes) road
 where a.base_id=b and a.date<before and a.status='active' and a.finished_at is null
 and coalesce(js.name,'') not in ('Completed','Cancelled','Replaced') and coalesce(ts.name,js.name,'') not in ('Completed','Back in Yard')
 -- Repeated shunting continues on the newer plan, so yesterday's line is not a separate unfinished job.
 and (road.yes or not coalesce(jt.is_shunting,false) or not exists(select 1 from public.allocation_trucks n where n.truck_id=a.truck_id and n.status='active' and n.date>a.date and n.date<=before))
 and (road.yes or h.state<>'available'
  -- Without a handover, only a main job with no completed trip is unfinished. Day shunting ends with its day.
  or (h.state is null and not coalesce(jt.is_shunting,false)
   and not exists(select 1 from public.trip_lines t where t.allocation_truck_id=a.id and t.activity_kind='primary' and t.trips>0)))
$function$
;

CREATE OR REPLACE FUNCTION app.ct_validate_new_job_file()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if TG_OP='UPDATE' and new.job_file is not distinct from old.job_file then return new;end if;
 if new.job_file is null then return new;end if;
 if not exists(select 1 from public.ethos_sales_orders o join public.ct_erp_companies c on c.company=o.company and c.enabled where o.name=new.job_file and o.docstatus=1 and o.diesel_sale is false and coalesce(o.status,'') not in ('Closed','Completed','Cancelled') and coalesce(o.delivery_status,'') <> 'Fully Delivered' and coalesce(o.per_delivered,0)<100) then raise exception 'Choose an approved open transport job file (or No job file created).';end if;
 new.job_file_state:=null;return new;
end $function$
;

CREATE OR REPLACE FUNCTION public.ct_close_shift_v3(p_date date, p_base text, p_shift text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
end $function$
;

CREATE OR REPLACE FUNCTION public.ct_confirm_handover(p_base text, p_date date, p_shift text, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 perform app.ct_check_open_shift(p_base,p_date,p_shift);
 if not app.base_has_shifts(p_base) then raise exception 'This base reports by whole day'; end if;
 insert into public.ct_handover_receipt(date,base_id,shift,items,note,confirmed_by,confirmed_by_name)
 values(p_date,p_base,p_shift,coalesce((select jsonb_agg(jsonb_build_object('truck_id',h.truck_id,'plate',t.plate,'state',h.state,'remarks',h.remarks,'from_date',h.date,'from_shift',h.shift) order by t.plate)
   from app.ct_handover_carry(p_date,p_base,p_shift) h join public.trucks t on t.id=h.truck_id),'[]'::jsonb),
  left(nullif(trim(p_note),''),500),auth.uid(),(select x.full_name from public.profiles x where x.id=auth.uid()))
 on conflict do nothing;
 if not found then raise exception 'This handover is already confirmed. Reload the page'; end if;
 return jsonb_build_object('ok',true);
end $function$
;

CREATE OR REPLACE FUNCTION public.ct_continuity_context(p_base text, p_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if not app.base_ok(p_base) or not app.can_read_date(p_date) then raise exception 'Not authorized'; end if;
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
end $function$
;

CREATE OR REPLACE FUNCTION public.ct_daily_overview(p_date date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select coalesce(jsonb_agg(jsonb_build_object('base_id',b.id,'name',b.name,'totals',r.x->'totals','signed',case when v.id is not null then jsonb_build_object('version',v.version,'by',v.signed_by_name,'at',v.signed_at,'trips',v.report->'totals'->'trips') end,
  'changed',v.id is not null and v.report->>'fingerprint'<>r.x->>'fingerprint','blockers',to_jsonb(app.ct_daily_blockers(r.x))) order by b.sort_order),'[]')
 from public.bases b cross join lateral (select app.ct_daily_build(b.id,p_date) x) r
 left join lateral (select * from public.ct_daily_report_version q where q.base_id=b.id and q.date=p_date order by q.version desc limit 1) v on true
 where b.active and app.ct_can_read_daily(b.id,p_date)
$function$
;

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
 return jsonb_build_object('live',r,'versions',v,'changes',case when jsonb_array_length(v)>0 then app.ct_daily_changes(v->0->'report',r) else '[]'::jsonb end,
  'blockers',to_jsonb(app.ct_daily_blockers(r)),'can_sign',app.can_reopen_shift(p_base,p_date));
end $function$
;

CREATE OR REPLACE FUNCTION public.ct_dispatch_choices()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
end $function$
;

CREATE OR REPLACE FUNCTION public.ct_dispatch_job_files()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r jsonb;
begin
 perform app.require_job_file_reader();
 with open as (select o.*,app.file_owner_clients(o.name) owners from public.ethos_sales_orders o join public.ct_erp_companies c on c.company=o.company and c.enabled where o.docstatus=1 and o.diesel_sale is false and coalesce(o.status,'') not in ('Closed','Cancelled','Completed') and coalesce(o.delivery_status,'')<>'Fully Delivered' and coalesce(o.per_delivered,0)<100 and app.job_file_current(o.name)=o.name)
 select jsonb_build_object('files',coalesce(jsonb_agg(jsonb_build_object('name',o.name,'clientId',o.owners[1],'location',o.job_location,'bl',o.bl_number,'status',o.status,'company',o.company,'description',left(o.description,160),'vessel',o.vessel_name,'perDelivered',o.per_delivered) order by o.name desc) filter(where cardinality(o.owners)=1),'[]'::jsonb),'unresolved',count(*) filter(where cardinality(o.owners)<>1)) into r from open o;
 return r;
end $function$
;

CREATE OR REPLACE FUNCTION public.ct_finish_work(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare b text:=p->>'base_id'; k uuid:=(p->>'truck_id')::uuid; before date:=least((p->>'before')::date,app.today()); o text:=p->>'outcome';
 note text:=left(nullif(trim(p->>'note'),''),500); newest uuid; plate text; l record; n int:=0;
begin
 if auth.uid() is null or not app.base_ok(b) or not (app.has_perm('allocation.edit') or app.has_perm('shift.enter')) then raise exception 'Not authorized'; end if;
 if o not in ('completed','cancelled','transferred') or o is null then raise exception 'Choose completed, cancelled or transferred'; end if;
 if note is null then raise exception 'Enter a short note'; end if;
 perform 1 from public.allocation_trucks a where a.id in (select u.line_id from app.ct_unfinished_lines(b,before) u where u.truck_id=k) for update;
 select u.line_id into newest from app.ct_unfinished_lines(b,before) u where u.truck_id=k order by u.date desc,u.line_id limit 1;
 if newest is null or newest is distinct from (p->>'line_id')::uuid then raise exception 'This job changed since you opened it. Reload the page'; end if;
 if exists(select 1 from app.ct_unfinished_lines(b,before) u where u.truck_id=k and u.on_road) then raise exception 'A trip is still on the road. Mark it arrived first'; end if;
 if exists(select 1 from public.ct_side_work w where w.truck_id=k and w.state='open') then raise exception 'Finish or cancel the open secondary work first'; end if;
 select t.plate into plate from public.trucks t where t.id=k;
 for l in select u.* from app.ct_unfinished_lines(b,before) u where u.truck_id=k loop
  update public.allocation_trucks a set finished_at=now(),finished_how=case o when 'completed' then 'job_completed' when 'transferred' then 'moved' else 'cancelled' end where a.id=l.line_id;
  insert into public.allocation_changes(date,base_id,job_id,allocation_truck_id,kind,detail,note)
  values(l.date,b,l.job_id,l.line_id,'status_changed',plate||': unfinished work '||o,note);
  n:=n+1;
 end loop;
 return jsonb_build_object('ok',true,'lines',n);
end $function$
;

CREATE OR REPLACE FUNCTION public.ct_handover_context(p_base text, p_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare result jsonb;
begin
 if not app.base_ok(p_base) or not app.can_read_date(p_date) then raise exception 'Not authorized'; end if;
 if not app.base_has_shifts(p_base) then return jsonb_build_object('current','[]'::jsonb,'carry','[]'::jsonb,'expected','[]'::jsonb); end if;
 select jsonb_build_object(
  'current',coalesce((select jsonb_agg(to_jsonb(h)-'reported_by') from public.ct_shift_handover h where h.date=p_date and h.base_id=p_base),'[]'::jsonb),
  'carry',coalesce((select jsonb_agg((to_jsonb(h)-'reported_by')||jsonb_build_object('target_shift',s)) from unnest(array['1st','2nd','3rd']) s cross join lateral app.ct_handover_carry(p_date,p_base,s) h),'[]'::jsonb),
  'expected',coalesce((select jsonb_agg(jsonb_build_object('shift',s,'truck_id',e.truck_id,'allocation_truck_id',e.allocation_truck_id,'job',to_jsonb(j),'allocation',to_jsonb(a))) from unnest(array['1st','2nd','3rd']) s cross join lateral app.ct_shift_expected(p_date,p_base,s) e left join public.allocation_trucks a on a.id=e.allocation_truck_id left join public.allocation_jobs j on j.id=a.job_id),'[]'::jsonb)
 ) into result; return result;
end $function$
;

CREATE OR REPLACE FUNCTION public.ct_mark_trip_arrived_v3(p_line uuid, p_date date, p_base text, p_shift text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if app.base_has_shifts(p_base) then
  if p_shift not in ('1st','2nd','3rd') or now()<app.ct_shift_start(p_date,p_shift) then raise exception 'This shift has not started'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_base||p_date::text||p_shift,0));
 end if;
 return public.mark_trip_arrived(p_line,p_date,p_base,p_shift);
end $function$
;

CREATE OR REPLACE FUNCTION public.ct_save_allocation(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare d date:=(p->>'date')::date; b text:=p->>'base_id'; s text:=coalesce(nullif(p->>'slot',''),'day'); a public.allocation_saves%rowtype;
begin
 if auth.uid() is null or not app.can_write_allocations(b,d) then raise exception 'Not authorized for this base and date'; end if;
 if not p ? 'seen' then raise exception 'Reload the page before saving'; end if;
 perform pg_advisory_xact_lock(hashtextextended('allocation'||b||d::text||s,0));
 select * into a from public.allocation_saves x where x.date=d and x.base_id=b and x.slot=s;
 if a.saved_at is distinct from nullif(p->>'seen','')::timestamptz then
  return jsonb_build_object('ok',false,'changed',true,'message','This allocation was saved by someone else while you were working on it.','seen',a.saved_at,'at',a.saved_at,'by',a.saved_by_name,
   'trucks',(select count(*) from public.allocation_trucks t where t.date=d and t.base_id=b and t.slot=s and t.status='active'));
 end if;
 return public.ct_save_allocation_plan_v2(p-'seen');
end $function$
;

CREATE OR REPLACE FUNCTION public.ct_save_allocation_plan(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare j jsonb;t jsonb;r jsonb; i int:=0;v_job uuid; a public.allocation_trucks;f text;st text;v_msg text;v_client uuid;v_plate text; available_files jsonb;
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
     if a.job_file is distinct from f then
      if available_files is null then available_files:=public.ct_dispatch_job_files()->'files';end if;
      if not exists(select 1 from jsonb_array_elements(available_files) e where e->>'name'=f and e->>'clientId'=v_client::text) then raise exception 'Select an open, approved Ethos job file for this client';end if;
     end if;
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
end $function$
;

CREATE OR REPLACE FUNCTION public.ct_save_allocation_plan_v2(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
end $function$
;

CREATE OR REPLACE FUNCTION public.ct_save_trip_lines_v3(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
end $function$
;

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
end $function$
;

CREATE OR REPLACE FUNCTION public.ct_shift_activity_choices(p_base text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if not app.base_ok(p_base) or not app.has_perm('shift.enter') then raise exception 'Not authorized'; end if;
 return jsonb_build_object(
 'customers',coalesce((select jsonb_agg(jsonb_build_object('id',c.name,'name',coalesce(nullif(c.customer_name,''),c.name)) order by coalesce(c.customer_name,c.name)) from public.ethos_customers c where c.source_system='ethos-apft' and not coalesce(c.disabled,false)),'[]'::jsonb),
 'consignees',coalesce((select jsonb_agg(jsonb_build_object('id',q.id,'name',q.name) order by q.name) from app.ct_consignee_choices() q),'[]'::jsonb),
 'files',coalesce((select jsonb_agg(jsonb_build_object('name',o.name,'customerId',o.customer,'customerName',o.customer_name,'consigneeId',app.normalize_name(o.consignee),'consignee',o.consignee,'location',o.job_location,'bl',o.bl_number) order by o.name desc) from app.ct_open_job_files() o),'[]'::jsonb)
 );
end $function$
;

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
end $function$
;

CREATE OR REPLACE FUNCTION public.ct_side_work_start(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare d date:=(p->>'date')::date; b text:=p->>'base_id'; s text:=p->>'shift'; k uuid:=(p->>'truck_id')::uuid;
 cust text:=nullif(p->>'ethos_customer',''); con text:=app.normalize_name(p->>'ethos_consignee'); f text:=nullif(p->>'job_file',''); a uuid; w uuid;
begin
 perform app.ct_check_open_shift(b,d,s);
 perform pg_advisory_xact_lock(hashtextextended(b||d::text||s,0));
 if not exists(select 1 from public.trucks t where t.id=k and t.active) then raise exception 'Choose a truck'; end if;
 if cust is null and con is null then raise exception 'Choose the secondary client or consignee'; end if;
 if f is null then raise exception 'Choose a matching job file or No job file created'; end if;
 if cust is not null and not exists(select 1 from public.ethos_customers c where c.source_system='ethos-apft' and c.name=cust and not coalesce(c.disabled,false)) then raise exception 'Unknown Ethos customer'; end if;
 if con is not null and not exists(select 1 from app.ct_consignee_choices() c where c.id=con) then raise exception 'Unknown Ethos consignee'; end if;
 if f not in ('__NO_FILE__','__NOT_SURE__') and not exists(select 1 from app.ct_open_job_files() o where o.name=f and (cust is null or o.customer=cust) and (con is null or app.normalize_name(o.consignee)=con)) then raise exception 'Secondary job file does not match the selected party'; end if;
 if exists(select 1 from public.ct_side_work x where x.truck_id=k and x.state='open') then raise exception 'This truck already has open secondary work'; end if;
 if app.base_has_shifts(b) then select e.allocation_truck_id into a from app.ct_shift_expected(d,b,s) e where e.truck_id=k;
 else select t.id into a from public.allocation_trucks t where t.truck_id=k and t.base_id=b and t.date=d and t.status='active' limit 1; end if;
 insert into public.ct_side_work(base_id,truck_id,allocation_truck_id,started_date,started_shift,ethos_customer,customer_name,ethos_consignee,job_file,file_state,route,remarks,created_by,created_by_name)
 values(b,k,a,d,s,cust,(select coalesce(nullif(c.customer_name,''),c.name) from public.ethos_customers c where c.source_system='ethos-apft' and c.name=cust limit 1),con,
  case when f in ('__NO_FILE__','__NOT_SURE__') then null else f end,case f when '__NO_FILE__' then 'none_yet' when '__NOT_SURE__' then 'not_sure' else 'linked' end,
  left(nullif(trim(p->>'route'),''),250),left(nullif(trim(p->>'remarks'),''),500),auth.uid(),(select x.full_name from public.profiles x where x.id=auth.uid())) returning id into w;
 return jsonb_build_object('ok',true,'id',w);
end $function$
;

CREATE OR REPLACE FUNCTION public.ct_sign_daily_report(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare b text:=p->>'base_id'; d date:=(p->>'date')::date; r jsonb; last public.ct_daily_report_version; ch jsonb:='[]'; stop text[];
 note text:=left(nullif(trim(p->>'note'),''),1000); why text:=left(nullif(trim(p->>'reason'),''),500);
begin
 if auth.uid() is null or d is null or not app.can_reopen_shift(b,d) then raise exception 'Only a supervisor of this base can sign the daily report'; end if;
 perform pg_advisory_xact_lock(hashtextextended('daily'||b||d::text,0));
 r:=app.ct_daily_build(b,d);
 if r->>'fingerprint' is distinct from p->>'fingerprint' then raise exception 'The figures changed since you opened this report. Reload and check them again'; end if;
 stop:=app.ct_daily_blockers(r);
 if cardinality(stop)>0 then raise exception '%',array_to_string(stop,' '); end if;
 if (r->'totals'->>'missing')::int>0 and note is null then raise exception 'Explain the trucks with no report before signing'; end if;
 select * into last from public.ct_daily_report_version x where x.base_id=b and x.date=d order by x.version desc limit 1;
 if last.id is not null then
  if last.report->>'fingerprint'=r->>'fingerprint' then raise exception 'This report is already signed and nothing has changed'; end if;
  if why is null then raise exception 'Enter the reason for the correction'; end if;
  ch:=app.ct_daily_changes(last.report,r);
 end if;
 insert into public.ct_daily_report_version(base_id,date,version,report,changes,note,reason,signed_by,signed_by_name)
 values(b,d,coalesce(last.version,0)+1,r,ch,note,case when last.id is not null then why end,auth.uid(),(select x.full_name from public.profiles x where x.id=auth.uid()));
 return jsonb_build_object('ok',true,'version',coalesce(last.version,0)+1);
end $function$
;

CREATE OR REPLACE FUNCTION public.ct_work_summary(p_base text, p_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
end $function$
;
