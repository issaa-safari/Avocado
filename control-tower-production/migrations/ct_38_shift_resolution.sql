-- One shift owns each resolution. Historical membership survives a later release.
create table app.ct_opening(
 base text not null, day date not null, slot text not null, truck uuid not null,
 line uuid, captured timestamptz not null default clock_timestamp(),
 primary key(base,day,slot,truck)
);
create table app.ct_resolution(
 line uuid primary key, truck uuid not null, base text not null, day date not null, slot text not null,
 outcome text not null check(outcome in ('completed','cancelled','transferred')),
 actual timestamptz not null, location text not null, evidence text not null, empty_return text, replacement uuid,
 released boolean not null, actor uuid not null, recorded timestamptz not null default clock_timestamp()
);
alter table app.ct_opening enable row level security;
alter table app.ct_resolution enable row level security;
revoke all on app.ct_opening,app.ct_resolution from public,anon,authenticated;
revoke execute on function public.ct_finish_work(jsonb) from public,anon,authenticated;

alter function app.ct_shift_expected(date,text,text) rename to ct_dynamic_expected;
create function app.ct_shift_expected(d date,b text,s text)
returns table(truck_id uuid,allocation_truck_id uuid) language sql stable security definer set search_path='' as $$
 with roster as (
  select e.truck_id k,e.allocation_truck_id a,0 priority from app.ct_dynamic_expected(d,b,s) e
  union all select o.truck,o.line,1 from app.ct_opening o where o.base=b and o.day=d and o.slot=s
  union all select r.truck,r.line,2 from app.ct_resolution r where r.base=b and r.day=d and r.slot=s
 )
 select distinct on(k) k,a from roster order by k,a is null,priority
$$;
create function app.ct_capture_roster(b text,d date,s text) returns void language sql security definer set search_path='' as $$
 insert into app.ct_opening(base,day,slot,truck,line)
 select b,d,s,e.truck_id,e.allocation_truck_id from app.ct_shift_expected(d,b,s) e
 on conflict do nothing
$$;
create function app.ct_shift_snapshot() returns trigger language plpgsql security definer set search_path='' as $$
begin
 perform app.ct_capture_roster(new.base_id,new.date,new.shift);
 return new;
end $$;
create trigger ct_snapshot_receipt after insert on public.ct_handover_receipt for each row execute function app.ct_shift_snapshot();
create trigger ct_snapshot_report after insert on public.shift_reports for each row execute function app.ct_shift_snapshot();
create trigger ct_snapshot_close after update of closed_at on public.shift_reports for each row when(new.closed_at is not null) execute function app.ct_shift_snapshot();
-- Older acknowledgements retain their original list even after a later correction.
insert into app.ct_opening(base,day,slot,truck,line)
 select r.base_id,r.date,r.shift,(i->>'truck_id')::uuid,h.allocation_truck_id
 from public.ct_handover_receipt r cross join lateral jsonb_array_elements(r.items) i
 left join public.ct_shift_handover h on h.base_id=r.base_id and h.truck_id=(i->>'truck_id')::uuid and h.date=(i->>'from_date')::date and h.shift=i->>'from_shift'
 on conflict do nothing;
insert into app.ct_opening(base,day,slot,truck,line)
 select h.base_id,h.date,h.shift,h.truck_id,h.allocation_truck_id from public.ct_shift_handover h on conflict do nothing;

-- Never let a status-only edit silently finalise an assignment.
alter table public.ct_shift_handover drop constraint ct_shift_handover_state_check;
alter table public.ct_shift_handover add constraint ct_shift_handover_state_check check(state in
 ('available','on_road','at_customer','waiting_fuel','loading','offloading','waiting_job','breakdown','standby','waiting_load','gatepass','empty_return'));
do $patch$
declare f text:=pg_get_functiondef('public.ct_save_trip_lines_v3(jsonb)'::regprocedure);
begin
 if position('''available'',''on_road''' in f)=0 then raise exception 'Unknown handover validation';end if;
 f:=replace(f,'''available'',''on_road''','''waiting_load'',''gatepass'',''empty_return'',''on_road''');
 execute f;
end $patch$;

-- Preserve attribution of completed trips when a second job follows in the same shift.
create function app.ct_protect_result() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if exists(select from app.ct_resolution r where r.line=old.allocation_truck_id) then
  if tg_op='DELETE' then raise exception 'Resolved trip requires supervisor review';end if;
  new.allocation_truck_id:=old.allocation_truck_id;
  if (new.trips,new.units,new.on_road,new.activity_kind,new.nil_reason,new.truck_id) is distinct from
     (old.trips,old.units,old.on_road,old.activity_kind,old.nil_reason,old.truck_id)
     and not coalesce(app.can_reopen_shift(old.base_id,old.date),false) then raise exception 'Resolved trip requires supervisor review';end if;
 end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $$;
create trigger ct_protect_result before update or delete on public.trip_lines for each row execute function app.ct_protect_result();

-- Explicit choice of a saved assignment. No loop over unrelated jobs of the truck.
create function public.ct_resolve_shift_job(p jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 b text:=p->>'base_id'; d date:=(p->>'date')::date; s text:=p->>'shift'; k uuid:=(p->>'truck_id')::uuid;
 a public.allocation_trucks; h public.ct_shift_handover; o text:=p->>'outcome'; ts timestamptz:=(p->>'actual')::timestamptz;
 loc text:=nullif(trim(p->>'location'),''); note text:=nullif(trim(p->>'note'),'');
 dest uuid:=nullif(p->>'replacement','')::uuid; released boolean:=p->>'dispatch'='release'; plate text;
begin
 perform pg_advisory_xact_lock(hashtextextended(b||d::text||s,0));
 perform app.ct_check_open_shift(b,d,s);
 if exists(select from public.ct_daily_report_version v where v.base_id=b and v.date=d) and not app.can_reopen_shift(b,d) then raise exception 'A signed day requires supervisor review';end if;
 if not app.ct_sees('shift') then raise exception 'Shift access required';end if;
 perform pg_advisory_xact_lock(hashtextextended('fleet/'||k,0));
 select * into a from public.allocation_trucks where id=(p->>'line_id')::uuid and base_id=b and truck_id=k and date<=d and status='active' and finished_at is null for update;
 if not found or a.moved_to_line is not null or (a.date=d and app.slot_rank(a.slot)>app.slot_rank(lower(s)) and s<>'Day') then raise exception 'Assignment changed. Reload Shift closing';end if;
 if ts is null or ts<app.ct_shift_start(d,s) or ts>=app.ct_shift_end(d,s) or ts>now() then raise exception 'Enter actual time within this shift (EAT)';end if;
 if loc is null or note is null or length(note)<4 or length(note)>500 or length(loc)>160 then raise exception 'Enter location and supporting details';end if;
 if coalesce(p->>'dispatch','') not in ('release','hold') or (released and not app.has_perm('allocation.edit')) then raise exception 'Dispatch must confirm release';end if;
 if exists(select from public.trip_lines where truck_id=k and on_road) then raise exception 'Confirm offload before resolving the journey';end if;
 if exists(select from public.ct_side_work where truck_id=k and state='open') then raise exception 'Finish secondary work first';end if;
 if exists(select from public.ct_shift_handover where truck_id=k and app.shift_key(date,shift)>app.shift_key(d,s))
 then raise exception 'A later handover exists. Review the latest shift';end if;
 if app.base_has_shifts(b) then
  select * into h from public.ct_shift_handover where date=d and base_id=b and shift=s and truck_id=k for update;
  if not found or h.allocation_truck_id is distinct from a.id or h.reported_at is distinct from (p->>'seen')::timestamptz then raise exception 'Save the current truck report and reload before resolving';end if;
 elsif not exists(select from public.trip_lines where date=d and base_id=b and shift=s and truck_id=k) then
  raise exception 'Save the truck report first';
 end if;
 if o='completed' then
  if coalesce(p->>'empty','') not in ('returned','none') then raise exception 'An outstanding empty return must carry forward';end if;
  if not exists(select from public.trip_lines l where l.truck_id=k and l.base_id=b and l.activity_kind='primary' and l.trips>0 and not l.on_road and app.shift_key(l.date,l.shift)<=app.shift_key(d,s)
   and (l.allocation_truck_id=a.id or (not app.base_has_shifts(b) and l.allocation_truck_id is null and l.date=d and a.date<d and (select count(*) from app.ct_unfinished_lines(b,d) u where u.truck_id=k)=1)))
  then raise exception 'Record the completed primary trip first. Loading or a gate pass is insufficient';end if;
  if exists(select from public.trip_lines l join app.ct_offload_log x on x.line_id=l.id where l.allocation_truck_id=a.id and x.actual_at>ts) then raise exception 'Completion precedes offload';end if;
 elsif o in ('transferred','cancelled') then
  if not app.can_reopen_shift(b,d) then raise exception 'Supervisor approval required';end if;
  if o='transferred' and (dest is null or dest=k or not exists(select from public.allocation_trucks n join public.allocation_jobs nj on nj.id=n.job_id join public.allocation_jobs j on j.id=a.job_id
   where n.truck_id=dest and n.base_id=b and n.date=d and n.status='active' and n.finished_at is null and
    (n.job_id=j.id or (a.job_file is not null and n.job_file=a.job_file and nj.client_id=j.client_id)))) then raise exception 'Assign a different replacement truck to this job first';end if;
 else raise exception 'Select a resolution';end if;
 perform app.ct_capture_roster(b,d,s);
 insert into app.ct_resolution(line,truck,base,day,slot,outcome,actual,location,evidence,empty_return,replacement,released,actor)
 values(a.id,k,b,d,s,o,ts,loc,note,p->>'empty',case when o='transferred' then dest end,released,auth.uid());
 if app.base_has_shifts(b) then
  update public.ct_shift_handover set state='available',remarks=concat_ws(' · ',o,loc,note,case when released then 'Dispatch released' else 'Await dispatch' end),reported_by=auth.uid(),reported_at=now(),status_since=ts
   where base_id=b and date=d and shift=s and truck_id=k;
 else
  update public.trip_lines set allocation_truck_id=a.id where truck_id=k and base_id=b and date=d and shift=s and activity_kind='primary' and allocation_truck_id is null;
 end if;
 update public.allocation_trucks set finished_at=clock_timestamp(),finished_how=case o when 'completed' then 'job_completed' when 'cancelled' then 'cancelled' else 'moved' end,
  status='replaced',replaced_at=clock_timestamp(),replaced_by=auth.uid() where id=a.id;
 update public.allocation_saves set saved_at=clock_timestamp(),saved_by=auth.uid(),saved_by_name=(select full_name from public.profiles where id=auth.uid()) where date=a.date and base_id=b and slot=a.slot;
 select t.plate into plate from public.trucks t where t.id=k;
 insert into public.allocation_changes(date,base_id,job_id,allocation_truck_id,kind,detail,note)
 values(a.date,b,a.job_id,a.id,'status_changed',plate||' · '||o||' · '||d||' '||s,loc||' · '||note);
 if not exists(select from public.allocation_trucks where truck_id=k and date=d and status='active') then
  if not released and exists(select from public.allocation_trucks where truck_id=k and date>d and status='active') then raise exception 'Review the future allocation before holding this truck';end if;
  if (app.ct_fleet_last(k,d)).reason not in ('yard','job') then raise exception 'Review the outstanding fleet hold first';end if;
  insert into app.ct_fleet_event(truck,base,day,reason,notes,actor)
  values(k,b,d,case when released then 'yard' else 'other' end,case when released then 'Dispatch released at ' else 'Awaiting dispatch clearance at ' end||loc,auth.uid());
 end if;
 return jsonb_build_object('ok',true);
end $$;
revoke all on function app.ct_dynamic_expected(date,text,text),app.ct_shift_expected(date,text,text),app.ct_capture_roster(text,date,text),app.ct_shift_snapshot(),app.ct_protect_result(),public.ct_resolve_shift_job(jsonb) from public,anon,authenticated;
grant execute on function public.ct_resolve_shift_job(jsonb) to authenticated;

-- Guard alternate clients and older tabs as well as the current allocation screen.
do $change$
declare f text:=pg_get_functiondef('public.ct_save_allocation_plan_v2(jsonb)'::regprocedure);
 pos text:=' for j in select value from jsonb_array_elements(coalesce(p->''jobs'',''[]'')) loop';
begin
 if position(pos in f)=0 then raise exception 'Unexpected allocation validator';end if;
 execute replace(f,pos,$body$
 if exists(select from jsonb_each_text(coalesce(p->'still_out','{}'::jsonb)) x where x.value in ('yard','move')) then
  raise exception 'Resolve the earlier assignment in Shift closing';
 end if;
 for j in select value from jsonb_array_elements(coalesce(p->'jobs','[]')) loop
  if not coalesce((j->>'removed')::boolean,false) and exists(
   select from public.statuses z where z.name in ('Completed','Cancelled','Back in Yard','Offloaded') and
    (z.id=nullif(j->>'status_id','')::uuid and not exists(select from public.allocation_jobs old where old.id=nullif(j->>'id','')::uuid and old.status_id=z.id)
    or exists(select from jsonb_array_elements(j->'trucks') x where nullif(x->>'status_id','')::uuid=z.id and not exists(
     select from public.allocation_trucks old where old.id=nullif(x->>'id','')::uuid and old.truck_status_id=z.id)))) then
   raise exception 'Use Shift closing to resolve a job';
  end if;
$body$);
end $change$;

-- Expose outcomes with the existing, base-scoped report, including day-only bases.
do $change$
declare f text:=pg_get_functiondef('public.ct_continuity_context(text,date)'::regprocedure);
begin
 if position('return jsonb_build_object(' in f)=0 then raise exception 'Unknown continuity function';end if;
 execute replace(f,'return jsonb_build_object(',$body$return jsonb_build_object(
 'resolutions',coalesce((select jsonb_agg(to_jsonb(x)-'actor' order by x.recorded) from app.ct_resolution x where x.base=p_base and x.day=p_date),'[]'::jsonb),
$body$);
end $change$;
notify pgrst,'reload schema';

-- Allocation amendments cannot silently remove work from a saved shift.
create function app.ct_keep_reported_job() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if old.status='active' and new.status='replaced' and not exists(select from app.ct_resolution r where r.line=old.id)
 and (exists(select from public.ct_shift_handover where allocation_truck_id=old.id)
   or exists(select from public.trip_lines where allocation_truck_id=old.id))
 then raise exception 'This assignment has a saved report. Resolve it in Shift closing before removing it.';end if;
 return new;
end $$;
create trigger ct_keep_reported_job before update of status on public.allocation_trucks for each row execute function app.ct_keep_reported_job();
revoke all on function app.ct_keep_reported_job() from public,anon,authenticated;

-- A completed assignment must not be silently re-opened by a stale report or paste.
create function app.ct_check_resolved_handover() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.state<>'available' and exists(select from app.ct_resolution r where r.line=new.allocation_truck_id
  and app.shift_key(r.day,r.slot)<=app.shift_key(new.date,new.shift))
 then raise exception 'Job already resolved. Reload before reporting a new job.';end if;
 return new;
end $$;
create trigger ct_check_resolved before insert or update on public.ct_shift_handover for each row execute function app.ct_check_resolved_handover();
revoke all on function app.ct_check_resolved_handover() from public,anon,authenticated;
