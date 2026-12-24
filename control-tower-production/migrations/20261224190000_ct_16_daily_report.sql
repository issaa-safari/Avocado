-- Daily management report: one calculation for every screen, signed versions that cannot be
-- edited, and a record of what changed after signing. Additive; no existing record is touched.

create table public.ct_daily_report_version (
 id uuid primary key default gen_random_uuid(),
 base_id text not null references public.bases(id), date date not null, version int not null check(version>0),
 report jsonb not null, changes jsonb not null default '[]', note text, reason text,
 signed_by uuid not null, signed_by_name text, signed_at timestamptz not null default now(),
 unique(base_id,date,version), check(version=1 or reason is not null)
);
alter table public.ct_daily_report_version enable row level security;
revoke all on public.ct_daily_report_version from public,anon,authenticated;
create or replace function app.ct_signed_report_is_final() returns trigger
language plpgsql security definer set search_path='' as $$
begin raise exception 'A signed report cannot be changed. Sign a corrected version instead'; end $$;
create trigger ct_signed_report_is_final before update or delete on public.ct_daily_report_version
 for each row execute function app.ct_signed_report_is_final();
revoke all on function app.ct_signed_report_is_final() from public,anon,authenticated;

-- One row per truck that owed an answer in each started shift. "missing" means nobody answered.
create or replace function app.ct_daily_build(b text,d date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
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
end $$;
revoke all on function app.ct_daily_build(text,date) from public,anon,authenticated;

-- Every truck answer that differs between two reports, with the old and new figures.
create or replace function app.ct_daily_changes(was jsonb,now_ jsonb) returns jsonb
language sql immutable set search_path='' as $$
 with a as (select x from jsonb_array_elements(was->'rows') x), b as (select x from jsonb_array_elements(now_->'rows') x)
 select coalesce(jsonb_agg(jsonb_build_object('shift',coalesce(b.x,a.x)->>'shift','plate',coalesce(b.x,a.x)->>'plate',
  'was',(select jsonb_object_agg(k,a.x->k) from unnest(array['answer','trips','containers','nil_reason','state','customers']) k where a.x is not null),
  'now',(select jsonb_object_agg(k,b.x->k) from unnest(array['answer','trips','containers','nil_reason','state','customers']) k where b.x is not null),
  'reopened_by',z->>'reopened_by_name','reopen_reason',z->>'reopen_reason') order by coalesce(b.x,a.x)->>'shift',coalesce(b.x,a.x)->>'plate'),'[]')
 from a full join b on a.x->>'shift'=b.x->>'shift' and a.x->>'truck_id'=b.x->>'truck_id'
 left join lateral (select y z from jsonb_array_elements(now_->'shifts') y where y->>'shift'=coalesce(b.x,a.x)->>'shift') q on true
 where a.x->>'key' is distinct from b.x->>'key'
$$;
revoke all on function app.ct_daily_changes(jsonb,jsonb) from public,anon,authenticated;

create or replace function app.ct_can_read_daily(b text,d date) returns boolean
language sql stable security definer set search_path='' as $$
 select app.base_ok(b) and app.can_read_date(d) and (app.has_perm('reports') or app.has_perm('dashboard') or app.has_perm('history') or app.has_perm('users'))
$$;
revoke all on function app.ct_can_read_daily(text,date) from public,anon,authenticated;

create or replace function app.ct_daily_blockers(r jsonb) returns text[]
language sql immutable set search_path='' as $$
 select array_remove(array[
  case when jsonb_array_length(r->'rows')=0 then 'No truck was allocated or reported on this day.' end,
  case when exists(select 1 from jsonb_array_elements(r->'shifts') s where s->>'shift' in ('1st','2nd','3rd','Day') and not (s->>'ended')::boolean) then 'The day has not ended yet.' end,
  (select 'Close first: '||string_agg(case s->>'shift' when 'Day' then 'the whole-day report' else (s->>'shift')||' shift' end,', ')||'.' from jsonb_array_elements(r->'shifts') s where (s->>'expected')::int>0 and (s->>'ended')::boolean and s->>'closed_at' is null)
 ],null)
$$;
revoke all on function app.ct_daily_blockers(jsonb) from public,anon,authenticated;

create or replace function public.ct_daily_report(p_base text,p_date date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare r jsonb; v jsonb;
begin
 if not app.ct_can_read_daily(p_base,p_date) then raise exception 'Not authorized'; end if;
 r:=app.ct_daily_build(p_base,p_date);
 select coalesce(jsonb_agg(to_jsonb(x)-'signed_by' order by x.version desc),'[]') into v from public.ct_daily_report_version x where x.base_id=p_base and x.date=p_date;
 return jsonb_build_object('live',r,'versions',v,'changes',case when jsonb_array_length(v)>0 then app.ct_daily_changes(v->0->'report',r) else '[]'::jsonb end,
  'blockers',to_jsonb(app.ct_daily_blockers(r)),'can_sign',app.can_reopen_shift(p_base,p_date));
end $$;

-- Every base this person may see, for the company view and the reminder on the Today page.
create or replace function public.ct_daily_overview(p_date date) returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('base_id',b.id,'name',b.name,'totals',r.x->'totals','signed',case when v.id is not null then jsonb_build_object('version',v.version,'by',v.signed_by_name,'at',v.signed_at,'trips',v.report->'totals'->'trips') end,
  'changed',v.id is not null and v.report->>'fingerprint'<>r.x->>'fingerprint','blockers',to_jsonb(app.ct_daily_blockers(r.x))) order by b.sort_order),'[]')
 from public.bases b cross join lateral (select app.ct_daily_build(b.id,p_date) x) r
 left join lateral (select * from public.ct_daily_report_version q where q.base_id=b.id and q.date=p_date order by q.version desc limit 1) v on true
 where b.active and app.ct_can_read_daily(b.id,p_date)
$$;

create or replace function public.ct_sign_daily_report(p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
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
end $$;
revoke all on function public.ct_daily_report(text,date),public.ct_daily_overview(date),public.ct_sign_daily_report(jsonb) from public,anon,authenticated;
grant execute on function public.ct_daily_report(text,date),public.ct_daily_overview(date),public.ct_sign_daily_report(jsonb) to authenticated;
