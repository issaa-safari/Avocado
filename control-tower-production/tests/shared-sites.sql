-- ct_30 shared-site attribution checks.
-- Run on a scratch database that has the Control Tower tables, a stub app.ct_coverage that
-- reads test_cover(truck,line,valid_from), then ct_30_shared_sites.sql. Rolled back at the end.
-- Never run on a production database.
begin;
insert into public.clients(id,name,free_hours) values
 ('00000000-0000-0000-0000-0000000000a1','RVP',24),('00000000-0000-0000-0000-0000000000a2','YOUFA',3),
 ('00000000-0000-0000-0000-0000000000a3','DE HUES',3),('00000000-0000-0000-0000-0000000000a4','APEX',3);
insert into app.ct_terms values('00000000-0000-0000-0000-0000000000a3','offload');
-- 25: Mombasa Rd drop shared by RVP (default 24 h) and De Hues (6 h here). 10: Youfa only.
-- 50: a drop site with no customer yet. 29: port, the loading place.
insert into public.client_geofences(client_id,wialon_geofence_id,free_hours) values
 ('00000000-0000-0000-0000-0000000000a1',25,null),('00000000-0000-0000-0000-0000000000a3',25,6),
 ('00000000-0000-0000-0000-0000000000a2',10,null);
insert into public.places(id,name) values
 ('00000000-0000-0000-0000-0000000000b1','ATHI-RIVER'),('00000000-0000-0000-0000-0000000000b2','NICT');
insert into public.place_geofences(place_id,wialon_geofence_id) values
 ('00000000-0000-0000-0000-0000000000b1',25),('00000000-0000-0000-0000-0000000000b1',10),
 ('00000000-0000-0000-0000-0000000000b1',50),('00000000-0000-0000-0000-0000000000b2',29);
-- Jobs: RVP NICT -> ATHI-RIVER; De Hues (consignee) NICT -> ATHI-RIVER; a job with no places.
insert into public.allocation_jobs(id,client_id,from_place_id,to_place_id) values
 ('00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-0000000000b2','00000000-0000-0000-0000-0000000000b1'),
 ('00000000-0000-0000-0000-0000000000c2','00000000-0000-0000-0000-0000000000a3','00000000-0000-0000-0000-0000000000b2','00000000-0000-0000-0000-0000000000b1'),
 ('00000000-0000-0000-0000-0000000000c3','00000000-0000-0000-0000-0000000000a4',null,null);
insert into public.allocation_trucks(id,job_id,truck_id,job_file) values
 ('00000000-0000-0000-0000-0000000000d1','00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000e1','SAL-ORD-2026-00263-1'),
 ('00000000-0000-0000-0000-0000000000d2','00000000-0000-0000-0000-0000000000c2','00000000-0000-0000-0000-0000000000e2',null),
 ('00000000-0000-0000-0000-0000000000d3','00000000-0000-0000-0000-0000000000c3','00000000-0000-0000-0000-0000000000e3',null),
 ('00000000-0000-0000-0000-0000000000d6','00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000e6','SAL-ORD-2026-00999');
insert into test_cover values
 ('00000000-0000-0000-0000-0000000000e1','00000000-0000-0000-0000-0000000000d1','2026-12-01'),
 ('00000000-0000-0000-0000-0000000000e2','00000000-0000-0000-0000-0000000000d2','2026-12-01'),
 ('00000000-0000-0000-0000-0000000000e3','00000000-0000-0000-0000-0000000000d3','2026-12-01'),
 ('00000000-0000-0000-0000-0000000000e6','00000000-0000-0000-0000-0000000000d6','2026-12-01');
-- Job control says file 00999 belongs to Apex, whatever the allocation says.
insert into public.job_file_owners(job_file,client_id) values('SAL-ORD-2026-00999','00000000-0000-0000-0000-0000000000a4');

create temp table cases(label text, truck uuid, site bigint, want_client text, want_hours numeric, want_stop text, want_activity text, want_method text);
insert into cases values
 ('RVP truck at shared drop',            '00000000-0000-0000-0000-0000000000e1',25,'RVP',24,'exit','Offloading','Allocation'),
 ('De Hues truck at the same drop',      '00000000-0000-0000-0000-0000000000e2',25,'DE HUES',6,'offload','Offloading','Allocation'),
 ('RVP truck at the Youfa site',         '00000000-0000-0000-0000-0000000000e1',10,'YOUFA',3,'exit','Offloading','Only customer at site · not on the job · review'),
 ('RVP truck at an unlinked Athi site',  '00000000-0000-0000-0000-0000000000e1',50,'RVP',24,'exit','Offloading','Allocation'),
 ('RVP truck at the port (From place)',  '00000000-0000-0000-0000-0000000000e1',29,'RVP',24,'exit','Loading','Allocation'),
 ('Job file owner wins',                 '00000000-0000-0000-0000-0000000000e6',25,null,null,null,null,'Customer not linked to this site · review'),
 ('No places on the job, shared site',   '00000000-0000-0000-0000-0000000000e3',25,null,null,null,null,'Customer not linked to this site · review'),
 ('No assignment, single-customer site', '00000000-0000-0000-0000-0000000000e9',10,'YOUFA',3,'exit','Offloading','Only customer at site'),
 ('No assignment, shared site',          '00000000-0000-0000-0000-0000000000e9',25,null,null,null,null,'No assignment · review');

insert into app.ct_watch(truck,site,place,arrived,evidence)
 select truck,site,label,'2026-12-20 10:00+03',label from cases;
select app.ct_reattribute(array(select id from app.ct_watch));

do $$ declare r record; bad int:=0; begin
 for r in select c.*,w.customer,w.free_hours,w.stop_rule,w.auto_activity,w.matched_by from cases c join app.ct_watch w on w.evidence=c.label loop
  if r.customer is distinct from r.want_client or r.free_hours is distinct from r.want_hours
   or (r.want_client is not null and r.stop_rule is distinct from r.want_stop)
   or r.auto_activity is distinct from r.want_activity or r.matched_by is distinct from r.want_method then
   bad:=bad+1; raise warning 'FAIL %: got % / % h / % / % / %',r.label,r.customer,r.free_hours,r.stop_rule,r.auto_activity,r.matched_by;
  else raise notice 'ok   %',r.label; end if;
 end loop;
 if bad>0 then raise exception '% attribution checks failed',bad; end if;
end $$;

-- Job control ownership: the owner's link to site 25 makes it Apex's visit there.
insert into public.client_geofences(client_id,wialon_geofence_id,free_hours) values('00000000-0000-0000-0000-0000000000a4',25,4);
select app.ct_reattribute(array(select id from app.ct_watch));
do $$ begin
 if (select customer||'/'||free_hours||'/'||matched_by from app.ct_watch where evidence='Job file owner wins') is distinct from 'APEX/4.00/Job file owner'
 then raise exception 'job file owner not applied'; end if;
 -- Apex now also links site 25, so the no-places Apex job resolves there too.
 if (select customer from app.ct_watch where evidence='No places on the job, shared site') is distinct from 'APEX'
 then raise exception 'customer site link not applied'; end if;
end $$;

-- Officer decisions win, including "not a customer stop".
insert into public.visit_decisions(truck_id,geofence_id,arrived_date,decision,client_id) values
 ('00000000-0000-0000-0000-0000000000e9',25,'2026-12-20','client','00000000-0000-0000-0000-0000000000a1'),
 ('00000000-0000-0000-0000-0000000000e1',10,'2026-12-20','wrong',null);
select app.ct_reattribute(array(select id from app.ct_watch));
do $$ begin
 if (select customer||'/'||free_hours||'/'||matched_by from app.ct_watch where evidence='No assignment, shared site') is distinct from 'RVP/24.00/Officer decision'
 then raise exception 'officer decision not applied'; end if;
 if (select coalesce(customer,'-')||'/'||coalesce(free_hours::text,'-')||'/'||matched_by from app.ct_watch where evidence='RVP truck at the Youfa site') is distinct from '-/-/Officer: not a customer stop'
 then raise exception 'not-a-customer decision not applied'; end if;
 raise notice 'ok   job file owner, customer site link and officer decisions';
end $$;
rollback;
