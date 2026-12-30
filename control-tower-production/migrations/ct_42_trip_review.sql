-- Additive review only. Never writes allocations, trip lines or ERP records.
create table app.ct_route_evidence (
  plate text not null, origin text not null, destination text not null,
  departed timestamptz not null, arrived timestamptz not null,
  prior_note text, prior_trip text, evidence text not null,
  primary key(plate,departed,destination), check(arrived>departed)
);
create table app.ct_trip_decisions (
  ref text not null, revision integer not null, decision text not null,
  evidence text not null, actor uuid not null, recorded timestamptz not null default now(),
  origin text,destination text,plate text,departed timestamptz,arrived timestamptz,learned_note text,learned_trip text,primary key(ref,revision)
);
revoke all on app.ct_route_evidence,app.ct_trip_decisions from public,anon,authenticated;

create function app.ct_review_access() returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.profiles p where p.id=auth.uid() and p.active
  and not p.must_change_password and p.all_bases and p.permissions @> array['job_control','dashboard']
  and (coalesce(cardinality(p.pages),0)=0 or 'jobs'=any(p.pages)));
$$;
revoke all on function app.ct_review_access() from public,anon,authenticated;

create function public.ct_trip_review() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare d date:=(now() at time zone 'Africa/Nairobi')::date;
begin
 if not app.ct_review_access() then raise exception 'Fleet-wide tracking and Ethos access required'; end if;
 return jsonb_build_object(
 'today',d,'generated',now(),
 'gpsAt',(select max(at) from public.gps_sync_log where mode in ('today','yesterday') and ok),
 'erpAt',(select min(updated_at) from public.ethos_sync_state where doctype in ('Delivery Note','Delivery Trip','Sales Invoice','Sales Order') having count(*)=4),
 'failed',exists(select 1 from public.ethos_sync_log l join public.ethos_sync_state s on s.doctype=case l.mode
  when 'changed:invoices' then 'Sales Invoice' when 'changed:notes' then 'Delivery Note' when 'changed:trips' then 'Delivery Trip' when 'changed:orders' then 'Sales Order' end
  where not l.ok and l.at>s.updated_at),
 'activity',(select jsonb_agg(jsonb_build_array(t.plate,l.date,l.activity_route,l.trips,l.dn_or_gate_pass,l.activity_job_file)) from public.trip_lines l join public.trucks t on l.truck_id=t.id where l.date>=d-38 and l.trips>0),
 'pendingInvoices',(select count(*) from public.ethos_sales_invoices where docstatus=1 and posting_date>=d-30 and (detail_synced_at is null or modified_at>detail_synced_at)),
 'pendingTrips',(select count(*) from public.ethos_delivery_trips where docstatus=1 and departure_time>=now()-interval '30 days' and dn_name is null and detail_synced_at is null),
 'history',(select jsonb_agg(h) from (
 select * from app.ct_route_evidence
 union all
 select v.plate,v.origin,v.destination,v.departed,v.arrived,v.learned_note,v.learned_trip,'Example'
 from (select distinct on(ref) * from app.ct_trip_decisions order by ref,revision desc) v
 join public.ethos_delivery_notes n on n.name=v.learned_note and n.docstatus=1 and not n.is_return
 join public.ethos_delivery_trips t on t.name=v.learned_trip and t.docstatus=1
 where v.decision='Documented') h),
 'decisions',(select jsonb_agg(x) from (select distinct on(ref) ref,revision,decision,evidence,recorded from app.ct_trip_decisions order by ref,revision desc)x),
 'stops',(select jsonb_agg(jsonb_build_array(t.plate,g.started_at,g.ended_at,g.geofence_ids,g.lat,g.lon,g.minutes) order by g.started_at,g.id)
 from public.gps_stops g join public.trucks t on t.id=g.truck_id where g.started_at>=now()-interval '38 days' and g.minutes>=30),
 'zones',(select jsonb_agg(jsonb_build_array(wialon_id,name,site_type)) from public.gps_geofences),
 'lines',(select jsonb_agg(jsonb_build_array(t.plate,a.date,a.job_file,f.name,p.name,j.ethos_consignee,a.id,
 exists(select 1 from public.place_geofences g where g.place_id=j.to_place_id),
 exists(select 1 from public.place_geofences g where g.place_id=j.from_place_id),j.ethos_customer_name,k.name))
 from public.allocation_trucks a join public.trucks t on t.id=a.truck_id join public.allocation_jobs j on j.id=a.job_id
 left join public.places f on f.id=j.from_place_id left join public.places p on p.id=j.to_place_id
 left join public.job_types k on k.id=j.job_type_id where a.status='active' and a.date>=d-38 and a.date<=d),
 'notes',(select jsonb_agg(jsonb_build_array(n.name,n.posting_date,coalesce(nullif(n.plate,''),t.plate),n.so_name,n.consignee,n.per_billed,n.status,n.docstatus,t.plate,n.customer_name))
 from public.ethos_delivery_notes n left join public.trucks t on n.truck_id=t.id where n.posting_date>=d-60 and not n.is_return and n.name not like '%-RET-%'),
 'trips',(select jsonb_agg(jsonb_build_array(r.name,(r.departure_time at time zone 'Africa/Nairobi')::date,coalesce(nullif(r.plate,''),t.plate),r.dn_name,s.delivery_note,r.docstatus,t.plate,r.so_name))
 from public.ethos_delivery_trips r left join public.ct_erp_trip_stops s on s.trip_name=r.name left join public.trucks t on t.id=r.truck_id where r.departure_time>=now()-interval '65 days'),
 'invoices',(select jsonb_agg(jsonb_build_array(v.name,v.posting_date,coalesce(nullif(i.plate,''),t.plate),i.dn_name,i.so_name,t.plate))
 from public.ethos_sales_invoices v join public.ethos_invoice_items i on i.invoice_name=v.name left join public.trucks t on t.id=i.truck_id
 where v.docstatus=1 and not v.is_return and v.posting_date>=d-65));
end $$;

create function public.ct_trip_decide(p jsonb) returns integer language plpgsql security definer set search_path='' as $$
declare k text:=p->>'ref'; n integer; v text:=p->>'decision'; e text:=trim(p->>'evidence');
 doc text:=nullif(upper(trim(p->>'note')),''); trip text; reg text; dep timestamptz; arr timestamptz;
begin
 if not app.ct_review_access() then raise exception 'Fleet-wide tracking and Ethos access required'; end if;
 if k is null or k !~ '^(exit|note|job|trip|map):[a-zA-Z0-9:_.+ -]{1,125}$'
 or v is null or v not in ('Open','Documented','Non-delivery','Escalated','Shunt logged')
 or e is null or length(e) not between 3 and 500 then raise exception 'Choose a decision and enter a reference or reason'; end if;
 perform pg_advisory_xact_lock(hashtextextended('review:'||k,0));
 select coalesce(max(revision),0) into n from app.ct_trip_decisions where ref=k;
 if n is distinct from (p->>'revision')::integer then raise exception 'Another review was saved. Refresh the list before continuing'; end if;
 if doc is not null then
  if v<>'Documented' or k !~ '^exit:[A-Z0-9]+:[0-9]{13}:[0-9]{13}$' or coalesce(length(p->>'origin'),0) not between 1 and 160 or coalesce(length(p->>'destination'),0) not between 1 and 160 then raise exception 'Confirm the GPS route before linking a note'; end if;
  reg:=split_part(k,':',2);dep:=to_timestamp(split_part(k,':',3)::double precision/1000);arr:=to_timestamp(split_part(k,':',4)::double precision/1000);
  if arr<dep or arr>now() or arr-dep>interval '10 days' then raise exception 'Check journey times';end if;
  select t.name into trip from public.ethos_delivery_notes a join public.ethos_delivery_trips t on t.dn_name=a.name
   where a.name=doc and a.docstatus=1 and not a.is_return and t.docstatus=1 and a.name not like '%-RET-%'
   and regexp_replace(upper(a.plate),'[^A-Z0-9]','','g')=reg and regexp_replace(upper(t.plate),'[^A-Z0-9]','','g')=reg
   and (t.departure_time at time zone 'Africa/Nairobi')::date between (dep at time zone 'Africa/Nairobi')::date-7 and (arr at time zone 'Africa/Nairobi')::date+7
   and a.posting_date between (dep at time zone 'Africa/Nairobi')::date-7 and (arr at time zone 'Africa/Nairobi')::date+7
   order by t.name limit 1;
  if trip is null then raise exception 'No submitted note and linked trip for that truck and date. Check the reference or leave the optional field empty';end if;
 end if;
 insert into app.ct_trip_decisions(ref,revision,decision,evidence,actor,plate,origin,destination,departed,arrived,learned_note,learned_trip)
 values(k,n+1,v,e,auth.uid(),reg,left(p->>'origin',160),left(p->>'destination',160),dep,arr,doc,trip);
 return n+1;
end $$;
revoke all on function public.ct_trip_review(), public.ct_trip_decide(jsonb) from public,anon,authenticated;
grant execute on function public.ct_trip_review(), public.ct_trip_decide(jsonb) to authenticated;
