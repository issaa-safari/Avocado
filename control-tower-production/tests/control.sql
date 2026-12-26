-- Synthetic isolated Postgres fixture only (see README). Never run on the live DB.
do $test$
declare f app.ct_followup; c record; j jsonb; d date:=(now() at time zone 'Africa/Nairobi')::date;
begin
 assert app.ct_shift_boundary('mb','2026-12-25 02:00+03')='2026-12-24 23:00+03'::timestamptz;
 assert app.ct_shift_boundary('mb','2026-12-25 15:30+03')='2026-12-25 15:30+03'::timestamptz;
 assert (select warning=20 from app.ct_watch);
 update public.gps_last_position set lon=39.005,at=now()-interval '2 minute',speed=80;
 perform app.ct_monitor();perform app.ct_monitor();
 assert (select stage=1 and finding='Unauthorised movement' from app.ct_movements);
 assert not exists(select from app.ct_followup where move_id is not null or kind='Speeding');
 update public.gps_last_position set lon=39.020,at=now()-interval '90 sec',speed=81;
 perform app.ct_monitor();
 assert (select stage=2 from app.ct_movements);
 assert (select count(*)=1 from app.ct_followup where kind='Speeding');
 update public.gps_last_position set lon=39.05,at=now()-interval '1 min';
 perform app.ct_monitor();
 assert (select priority=3 and escalated is not null from app.ct_followup where move_id is not null);
 update public.gps_last_position set lon=39.10,at=now();
 perform app.ct_monitor();perform app.ct_monitor();
 assert (select count(*)=1 from app.ct_followup where move_id is not null);
 select * into f from app.ct_followup where move_id is not null;
 assert f.priority=4 and f.management_at is not null;
 perform public.ct_track_action(jsonb_build_object('op','ack','id',f.id,'seen',f.updated,'note','Driver called'));
 begin
  perform public.ct_track_action(jsonb_build_object('op','close','id',f.id,'seen',f.updated,'note','Old browser'));
  raise exception 'Stale close allowed';
 exception when others then if sqlerrm not like 'Case changed%' then raise;end if;end;
 update app.ct_followup set opened=now()-interval '1 day',due=now()-interval '1 hour' where id=f.id;
 perform app.ct_monitor();perform app.ct_monitor();
 assert (select handed and acknowledged is not null from app.ct_followup where id=f.id);
 assert (select count(*)=1 from app.ct_journal where object_id=f.id and kind='Shift handover');
 assert (select count(*)=1 from app.ct_journal where object_id=f.id and kind='Missed follow-up');
 perform public.ct_track_action(jsonb_build_object('op','terms','client',auth.uid(),'site',1,'hours',48,'warning',40,'stop','exit','note','Contract'));
 perform app.ct_monitor();
 assert (select warning=40 from app.ct_contract);
 insert into public.ct_erp_companies values('Company',true,'Test');
 insert into public.ethos_sync_log(at,mode,ok) values(now(),'headers:orders',true);
 insert into public.ethos_sales_orders(name,company,docstatus,source_system,diesel_sale,description,customer,created_at)
 values('FILE1','Company',1,'ethos-apft',false,'Transport of bitumen','Client',now()-interval '1 hour');
 insert into public.ethos_delivery_trips(name,truck_id,company,docstatus,source_system,so_name,departure_time,created_at)
 values('TRIP1',auth.uid(),'Company',1,'ethos-apft','FILE1',now()-interval '1min',now()-interval '2 min');
 select * into c from app.ct_coverage(auth.uid(),now());
 assert c.issue='Allocation missing',c.issue;
 insert into public.ethos_sales_invoices(name,source_system,docstatus,so_name,company) values('INV1','ethos-apft',1,'FILE1','Company');
 j:=public.ct_file_signals('mb');
 assert j#>>'{FILE1,invoices,0}'='INV1',j::text;
 insert into public.allocation_jobs(id,base_id,cargo_type_id,ethos_customer) values(auth.uid(),'mb',auth.uid(),'Client');
 insert into public.allocation_trucks(id,truck_id,base_id,job_id,status,date,slot,created_at,updated_at)
 values(auth.uid(),auth.uid(),'mb',auth.uid(),'active',case when (now() at time zone 'Africa/Nairobi')::time<'06:00' then d-1 else d end,'day',now(),now());
 insert into public.allocation_saves(date,base_id,slot,saved_at) select date,base_id,slot,now() from public.allocation_trucks;
 select * into c from app.ct_coverage(auth.uid(),now());
 assert c.issue='Job file missing',c.issue;
 perform public.ct_track_action(jsonb_build_object('op','confirm','truck',auth.uid(),'id',auth.uid(),'cargo',auth.uid(),'file','FILE1','seen',now(),'note','Confirmed cargo'));
 select * into c from app.ct_coverage(auth.uid(),now());
 assert c.issue='Authorised',c.issue;
 perform app.ct_monitor();
 assert (select closed is not null from app.ct_followup where id=f.id);
 assert (select finding='Unauthorised movement' and allocation is null from app.ct_movements);
 perform public.ct_track_action(jsonb_build_object('op','permit','truck',auth.uid(),'purpose','Workshop','due',now()+interval '1 hour','note','Service'));
 perform app.ct_log_departure(auth.uid(),'mb',now()+interval '1 sec','yard',null,15);
 perform app.ct_evaluate();
 assert (select count(*)=1 from app.ct_followup where move_id is not null);
 assert exists(select 1 from app.ct_movements where permit is not null);
 assert public.ct_tracking_report('mb',d)?'officers';
 begin
  perform public.ct_file_signals('other'); raise exception 'Base leaked';
 exception when others then if sqlerrm not like 'File selection%' then raise;end if;end;
 update public.profiles set permissions=array['dashboard'];
 begin
  perform public.ct_track_action(jsonb_build_object('op','permit','truck',auth.uid(),'purpose','Workshop','due',now()+interval '1 hour','note','Service'));
  raise exception 'Viewer could write';
 exception when others then if sqlerrm not like 'Tracking work%' then raise;end if;end;
end $test$;
