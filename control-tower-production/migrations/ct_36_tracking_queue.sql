-- Apply in one transaction after ct_35. Keep one UI card per truck,
-- but decisions and evidence belong to individual journeys.
select pg_advisory_xact_lock(hashtextextended('ct-monitor',0));
alter table app.ct_movements add column separate_case boolean not null default false;
alter table app.ct_movements alter column separate_case set default true;
update app.ct_movements set separate_case=true where stopped is null;

create or replace function app.ct_case(k uuid,b text,typ text,key_ text,info text,level_ int default 1,m uuid default null,visit uuid default null,deadline timestamptz default null) returns void
language plpgsql set search_path='' as $$
declare obj uuid;
begin
 -- Do not reopen old journeys that were consolidated before this release.
 if m is not null and exists(select 1 from app.ct_movements z where z.id=m and not z.separate_case)
    and not exists(select 1 from app.ct_followup where truck=k and episode=key_) then return;end if;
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
create function app.ct_answer_journey(target uuid,k uuid,line_ uuid,file_ text,note_ text) returns int language plpgsql set search_path='' as $$
declare n int;
begin
 with shut as (update app.ct_followup f set closed=now(),updated=clock_timestamp(),owner_name=coalesce(f.owner_name,(select full_name from public.profiles where id=auth.uid())),allocation=line_,resolved_file=file_,detail=concat_ws(' · ',f.detail,note_)
   where f.move_id=target and f.truck=k and app.base_ok(f.base) and f.closed is null
    and exists(select 1 from app.ct_movements current_move where current_move.id=f.move_id and current_move.truck=k
     and not exists(select 1 from app.ct_movements newer where newer.truck=k and newer.started>current_move.started and newer.stage>0))
    returning f.id),
 j as (insert into app.ct_journal(object_id,kind,actor,note,details) select id,'Job assigned',auth.uid(),note_,jsonb_build_object('line',line_,'file',file_) from shut returning 1)
 select count(*) into n from j;
 if target is not null and n<>1 then raise exception 'Journey changed. Refresh Alerts.';end if;
 return n;
end $$;

create or replace function public.ct_approve_movement(p jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare k uuid:=(p->>'truck')::uuid; note_ text:=left(nullif(trim(p->>'note'),''),500); n int;
begin
 perform public.ct_track_action(jsonb_build_object('op','permit','truck',k,'purpose',p->>'purpose','due',p->>'due','note',note_));
 with shut as (update app.ct_followup f set closed=now(),updated=clock_timestamp(),owner_name=coalesce(f.owner_name,(select full_name from public.profiles where id=auth.uid())),detail=concat_ws(' · ',p->>'purpose',note_)
  where f.move_id=(p->>'journey')::uuid and f.truck=k and app.base_ok(f.base) and f.closed is null
    and exists(select 1 from app.ct_movements current_move where current_move.id=f.move_id and current_move.truck=k
     and not exists(select 1 from app.ct_movements newer where newer.truck=k and newer.started>current_move.started and newer.stage>0))
    returning f.id),
 j as (insert into app.ct_journal(object_id,kind,actor,note) select id,'Approved without a job',auth.uid(),note_ from shut returning 1) select count(*) into n from j;
 if n<>1 then raise exception 'Journey changed. Refresh Alerts.';end if;
 return jsonb_build_object('ok',true,'cases',n);
end $$;

revoke execute on function app.ct_answer_journey(uuid,uuid,uuid,text,text) from public,anon,authenticated;
do $upgrade$
declare src text:=pg_get_functiondef('public.ct_assign_job(jsonb)'::regprocedure);
 eval_ text:=pg_get_functiondef('app.ct_evaluate()'::regprocedure);
begin
 if position('app.ct_answer_cases(k,line_.id' in src)=0 or position('(f.allocation is null or f.allocation=c.line)' in eval_)=0
 then raise exception 'Unexpected allocation or monitor version';end if;
 execute replace(src,'app.ct_answer_cases(k,line_.id','app.ct_answer_journey((p->>''journey'')::uuid,k,line_.id');
 -- Only a file on the original allocation can resolve a case automatically.
 execute replace(eval_,'(f.allocation is null or f.allocation=c.line)','f.allocation=c.line');
end $upgrade$;
drop function app.ct_answer_cases(uuid,uuid,text,text);

-- An officer explicitly takes responsibility for a base until its next shift.
-- Do not infer duty from logins, or overwrite a named handoff.
alter table app.ct_followup add duty_officer uuid;
create table app.ct_duty(
 base text not null, boundary timestamptz not null, officer uuid not null,
 accepted timestamptz not null default now(),primary key(base,boundary)
);
revoke all on app.ct_duty from public,anon,authenticated;
create function public.ct_take_shift(p_base text) returns integer
language plpgsql security definer set search_path='' as $$
declare actor text:=app.ct_alert_worker(); boundary_ timestamptz:=app.ct_shift_boundary(p_base,now()); n int;
begin
 if actor is null or not coalesce(app.base_ok(p_base),false)
 or not exists(select 1 from public.bases where id=p_base and active) then raise exception 'Tracking access for this base required';end if;
 perform pg_advisory_xact_lock(hashtextextended('ct-monitor',0));
 insert into app.ct_duty values(p_base,boundary_,auth.uid(),now()) on conflict do nothing;
 if not exists(select 1 from app.ct_duty where base=p_base and boundary=boundary_ and officer=auth.uid())
 then raise exception 'Another officer has already taken this shift';end if;
 with claimed as (
  update app.ct_followup f set owner_name=actor,duty_officer=auth.uid(),handed=false,updated=clock_timestamp(),
   rollover=case when opened<boundary_ then boundary_ else rollover end
  where f.base=p_base and f.closed is null and
   (f.owner_name is null or (f.opened<boundary_ and f.duty_officer is not null))
   and f.owner_name is distinct from 'Supervisor'
   and not exists(select 1 from app.ct_journal j where j.object_id=f.id and (
      (j.at>=boundary_ and j.kind in ('take','handover','ack','Shift accepted')) or
      (j.kind in ('handover','take','ack') and j.actor is distinct from f.duty_officer
        and j.at>coalesce((select max(t.at) from app.ct_journal t where t.object_id=f.id and t.kind='Shift accepted'),'-infinity'))))
  returning f.id)
 insert into app.ct_journal(object_id,actor,kind,note)
 select id,auth.uid(),'Shift accepted',actor from claimed;
 get diagnostics n=row_count;
 return n;
end $$;
revoke execute on function public.ct_take_shift(text) from public,anon;
grant execute on function public.ct_take_shift(text) to authenticated;

create function app.ct_route_case() returns trigger language plpgsql set search_path='' as $$
declare staff record;
begin
 select p.full_name,p.id into staff from app.ct_duty d join public.profiles p on p.id=d.officer
 where d.base=new.base and d.boundary=app.ct_shift_boundary(new.base,new.opened)
 and p.active and not p.must_change_password and (p.all_bases or new.base=any(p.bases))
 and (p.pages is null or 'alerts'=any(p.pages)) and p.permissions && array['job_control','users','shift.reopen'];
 if found then
  update app.ct_followup set duty_officer=staff.id,owner_name=staff.full_name where id=new.id;
  insert into app.ct_journal(object_id,actor,kind,note) values(new.id,null,'Duty assignment',staff.full_name);
 end if;
 return new;
end $$;
create trigger ct_route_case after insert on app.ct_followup for each row
 when(new.owner_name is null and new.closed is null) execute function app.ct_route_case();

-- Reconcile only the precise gap that ended. Keep escalations and officer
-- investigations open for explicit review, with signal recovery in the journal.
create function app.ct_sync_recovery() returns void language sql set search_path='' as $$
 with recovered as (
  update app.ct_followup f set updated=clock_timestamp(),
   closed=case when f.acknowledged is null and f.escalated is null and f.management_at is null and not f.handed
      and not exists(select 1 from app.ct_journal a where a.object_id=f.id and a.actor is not null and a.kind<>'Shift accepted')
      then now() end
  from app.ct_gaps g where f.truck=g.truck and g.ends is not null and f.closed is null and f.kind='GPS offline'
   and f.episode='gap/'||extract(epoch from g.starts-interval '15 minutes')
   and not exists(select 1 from app.ct_journal j where j.object_id=f.id and j.kind='Signal returned')
  returning f.id,g.ends,f.closed)
 insert into app.ct_journal(object_id,kind,note,details)
 select id,'Signal returned',to_char(ends at time zone 'Africa/Nairobi','DD Mon HH24:MI')||' EAT'||case when closed is null then ' · review required' else ' · automatically resolved' end,
  jsonb_build_object('recovered',ends) from recovered
$$;
revoke execute on function app.ct_route_case(),app.ct_sync_recovery() from public,anon,authenticated;
alter function app.ct_monitor() rename to ct_monitor_before_queue;
create function app.ct_monitor() returns void language plpgsql security definer set search_path='' as $$
begin
 if not pg_try_advisory_xact_lock(hashtextextended('ct-monitor',0)) then return;end if;
 perform app.ct_monitor_before_queue();
 perform app.ct_sync_recovery();
end $$;
revoke execute on function app.ct_monitor() from public,anon,authenticated;
notify pgrst,'reload schema';

alter function public.ct_tracking_desk() set schema app;
revoke execute on function app.ct_tracking_desk() from public,anon,authenticated;
create function public.ct_tracking_desk() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare desk jsonb:=app.ct_tracking_desk();
begin
 if not app.ct_sees('alerts') then return desk;end if;
 return desk||jsonb_build_object('duty',coalesce((
  select jsonb_object_agg(b.id,p.full_name) from public.bases b
  left join app.ct_duty d on d.base=b.id and d.boundary=app.ct_shift_boundary(b.id,now())
  left join public.profiles p on p.id=d.officer where b.active and app.base_ok(b.id)
 ),'{}'::jsonb));
end $$;
revoke execute on function public.ct_tracking_desk() from public,anon;
grant execute on function public.ct_tracking_desk() to authenticated;
do $report$
declare src text:=pg_get_functiondef('public.ct_tracking_report(text,date)'::regprocedure);
begin
 if position('''Missed follow-up'',''Shift handover''' in src)=0 or position('''escalate'',''route''' in src)=0 then raise exception 'Unexpected report version';end if;
 execute replace(replace(src,'''Missed follow-up'',''Shift handover''','''Missed follow-up'',''Shift handover'',''Duty assignment'',''Shift accepted'''),
  '''escalate'',''route''','''escalate'',''route'',''Duty assignment'',''Shift accepted''');
end $report$;
