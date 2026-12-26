-- Alerts: one case per truck, and a job can be assigned from the alert.
-- A tracker may add a truck to the running shift's allocation; it can never change or remove the plan.
select pg_advisory_xact_lock(hashtextextended('ct-monitor',0));
alter table public.allocation_jobs add tracking_by text, add tracking_at timestamptz;
comment on column public.allocation_jobs.tracking_by is 'Who added this job from an alert; dispatch completes the details.';

-- Writing an allocation needs allocation.edit, or this one checked action (set only inside ct_assign_job).
create or replace function app.can_write_allocations(p_base text,p_date date) returns boolean language sql stable security definer set search_path='' as $$
 select (app.has_perm('allocation.edit') or (app.has_perm('job_control') and current_setting('app.tracking_add',true)=auth.uid()::text)) and app.base_ok(p_base) and app.write_date_ok(p_date) $$;

-- The working day and shift right now.
create function app.ct_running_shift(b text,ts timestamptz default now(),out d date,out s text) language sql stable security definer set search_path='' as $$
 with l as (select ts at time zone 'Africa/Nairobi' t)
 select case when app.base_has_shifts(b) and t::time<'06:00' then t::date-1 else t::date end,
  case when not app.base_has_shifts(b) then 'Day' when t::time<'06:00' or t::time>='23:00' then '3rd' when t::time<'15:30' then '1st' else '2nd' end from l $$;

-- A plan saved for an earlier shift still counts while no newer plan replaced it, as in Shift closing.
do $$ declare s text:=pg_get_functiondef('app.ct_coverage(uuid,timestamptz)'::regprocedure); mark text:='    or exists(select 1 from public.trip_lines l where l.allocation_truck_id=t.id and l.on_road'; begin
 if position(mark in s)=0 then raise exception 'ct_coverage is not the expected version'; end if;
 execute replace(s,mark,'    or exists(select 1 from app.ct_running_shift(t.base_id,ts) n where app.base_has_shifts(t.base_id) and n.d=t.date and t.slot<>''day'' and app.effective_slot(t.date,t.base_id,n.s)=t.slot)'||chr(10)||mark);
end $$;

-- A truck that tracking added later is not missing from the shifts that had already ended.
do $$ declare s text:=pg_get_functiondef('app.ct_shift_expected(date,text,text)'::regprocedure); mark text:='  and a.slot=app.effective_slot(d,b,s)'; begin
 if position(mark in s)=0 then raise exception 'ct_shift_expected is not the expected version'; end if;
 execute replace(s,mark,mark||chr(10)||'  and (j.tracking_at is null or app.ct_shift_end(d,s)>j.tracking_at)');
end $$;

-- One open journey case per truck: a new journey takes over the open case, an older one never opens another.
create or replace function app.ct_case(k uuid,b text,typ text,key_ text,info text,level_ int default 1,m uuid default null,visit uuid default null,deadline timestamptz default null) returns void
language plpgsql set search_path='' as $$
declare obj uuid; start_ timestamptz;
begin
 if key_ like 'move/%' and m is not null then
  select started into start_ from app.ct_movements where id=m;
  if exists(select 1 from app.ct_followup f join app.ct_movements o on o.id=f.move_id where f.truck=k and f.episode like 'move/%' and f.episode<>key_ and o.started>=start_) then return; end if;
  if not exists(select 1 from app.ct_followup f where f.truck=k and f.episode=key_) then
   update app.ct_followup f set episode=key_,move_id=m,kind=typ,detail=info,priority=greatest(f.priority,level_),updated=clock_timestamp(),
    escalated=coalesce(f.escalated,case when level_>=3 then now() end),management_at=coalesce(f.management_at,case when level_>=4 then now() end)
    where f.id=(select x.id from app.ct_followup x where x.truck=k and x.closed is null and x.episode like 'move/%' order by x.opened desc limit 1) returning f.id into obj;
   if obj is not null then insert into app.ct_journal(object_id,kind,note) values(obj,'Next journey',info); return; end if;
  end if;
 end if;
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
-- Existing open journey cases: the newest per truck stays open, the others go to the history.
with old as (
 select f.id,row_number() over(partition by f.truck order by m.started desc,f.id) n from app.ct_followup f join app.ct_movements m on m.id=f.move_id where f.closed is null and f.episode like 'move/%'
),shut as (
 update app.ct_followup f set closed=now(),updated=clock_timestamp(),detail=concat_ws(' · ',f.detail,'Joined to the newer case of this truck') from old where old.id=f.id and old.n>1 returning f.id
) insert into app.ct_journal(object_id,kind,note) select id,'Joined','One case per truck' from shut;

-- A normal allocation saved after the truck stopped also answers the case, when the journey was in that shift.
do $$ declare s text:=pg_get_functiondef('app.ct_evaluate()'::regprocedure); a text:='(journey.stopped is null or journey.allocation is not null)'; begin
 if position(a in s)=0 then raise exception 'ct_evaluate is not the expected version'; end if;
 execute replace(s,a,'(journey.stopped is null or journey.allocation is not null or exists(select 1 from public.allocation_trucks z where z.truck_id=x.truck and z.status=''active'' and z.job_file is not null
   and journey.started>=app.ct_shift_start(z.date,case when z.slot=''day'' and app.base_has_shifts(z.base_id) then ''1st'' else z.slot end)))');
end $$;

create function app.ct_alert_worker() returns text language sql stable security definer set search_path='' as $$
 select full_name from public.profiles where id=auth.uid() and active and not must_change_password and app.ct_sees('alerts') and (app.has_perm('job_control') or app.has_perm('shift.reopen') or app.has_perm('users')) $$;

-- Close the truck's journey cases with the allocation that answers them. The departure record is not rewritten.
create function app.ct_answer_cases(k uuid,line_ uuid,file_ text,note_ text) returns int language plpgsql set search_path='' as $$
declare n int;
begin
 with shut as (update app.ct_followup f set closed=now(),updated=clock_timestamp(),owner_name=coalesce(f.owner_name,(select full_name from public.profiles where id=auth.uid())),allocation=line_,resolved_file=file_,detail=concat_ws(' · ',f.detail,note_)
   where f.truck=k and f.closed is null and f.move_id is not null and f.kind not in ('Temporary job','Customer delay','Route check') returning f.id),
 j as (insert into app.ct_journal(object_id,kind,actor,note,details) select id,'Job assigned',auth.uid(),note_,jsonb_build_object('line',line_,'file',file_) from shut returning 1)
 select count(*) into n from j;
 return n;
end $$;

create function public.ct_assign_job(p jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare k uuid:=(p->>'truck')::uuid; b text; d date; s text; slot_ text; o public.ethos_sales_orders; actor text; r jsonb; job uuid; line_ public.allocation_trucks; owner_ public.allocation_jobs; cases int;
 note_ text:=left(nullif(trim(p->>'note'),''),300); type_ uuid:=nullif(p->>'job_type','')::uuid;
begin
 select full_name into actor from public.profiles where id=auth.uid() and active and not must_change_password;
 if actor is null or not (app.has_perm('allocation.edit') or (app.has_perm('job_control') and app.ct_sees('alerts'))) then raise exception 'You cannot assign jobs'; end if;
 select base_id into b from public.trucks where id=k and active;
 if not found then raise exception 'Truck not found'; end if;
 b:=coalesce(nullif(p->>'base',''),b);
 if b is null then raise exception 'This truck has no base. Set it in Master data first'; end if;
 if not app.base_ok(b) then raise exception 'You cannot work at that base'; end if;
 if note_ is null then raise exception 'Write what the driver said'; end if;
 select r_.d,r_.s into d,s from app.ct_running_shift(b) r_;
 if exists(select 1 from public.shift_reports x where x.date=d and x.base_id=b and x.shift=s and x.closed_at is not null) then raise exception 'This shift is already closed'; end if;
 select * into o from app.ct_open_job_files() f where f.name=p->>'file';
 if not found then raise exception 'Choose an open Ethos job file'; end if;
 -- Use the plan that is in effect now, so no truck drops out of it.
 slot_:=case when exists(select 1 from public.allocation_jobs j left join public.statuses z on z.id=j.status_id where j.date=d and j.base_id=b and coalesce(z.name,'')<>'Cancelled') then app.effective_slot(d,b,s) when app.base_has_shifts(b) then s else 'day' end;
 perform pg_advisory_xact_lock(hashtextextended('allocation'||b||d::text||slot_,0));
 select * into line_ from public.allocation_trucks a where a.truck_id=k and a.date=d and a.base_id=b and a.slot=slot_ and a.status='active';
 if found then
  if line_.job_file is not null then raise exception '%','This truck is already allocated to '||line_.job_file; end if;
  select * into owner_ from public.allocation_jobs where id=line_.job_id;
  if owner_.ethos_customer is distinct from o.customer and owner_.ethos_customer is not null or owner_.ethos_consignee is not null and app.normalize_name(owner_.ethos_consignee) is distinct from app.normalize_name(o.consignee)
   then raise exception '%','Dispatch planned this truck for '||coalesce(owner_.ethos_consignee,owner_.ethos_customer_name,'another customer')||'. Ask dispatch to change it'; end if;
  update public.allocation_trucks set job_file=o.name,job_file_state=null where id=line_.id;
  update public.allocation_saves set saved_by=auth.uid(),saved_at=clock_timestamp() where base_id=b and date=d and slot=slot_;
  insert into public.allocation_changes(date,base_id,job_id,allocation_truck_id,kind,detail,note,created_by) values(d,b,line_.job_id,line_.id,'job_file_changed','Tracking added '||o.name,note_,auth.uid());
 else
  if type_ is null then select id into type_ from public.job_types where active and name='Transport / Delivery'; end if;
  perform set_config('app.tracking_add',auth.uid()::text,true);
  r:=public.ct_save_allocation_plan_v2(jsonb_build_object('date',d,'base_id',b,'slot',slot_,'confirm_moves','[]'::jsonb,'reasons','{}'::jsonb,'still_out',coalesce(p->'still_out','{}'),
   'jobs',jsonb_build_array(jsonb_build_object('job_type_id',type_,'ethos_customer',o.customer,'ethos_consignee',o.consignee,'cargo_type_id',nullif(p->>'cargo',''),'from_place_id',nullif(p->>'from',''),'to_place_id',nullif(p->>'to',''),
    'trucks',jsonb_build_array(jsonb_build_object('truck_id',k,'driver_id',nullif(p->>'driver',''),'trailer_id',nullif(p->>'trailer',''),'file_choice',o.name))))));
  perform set_config('app.tracking_add','',true);
  if not coalesce((r->>'ok')::boolean,false) then return r; end if;
  job:=(r->'job_ids'->>0)::uuid;
  update public.allocation_jobs set tracking_by=actor,tracking_at=now() where id=job;
  select * into line_ from public.allocation_trucks where job_id=job and truck_id=k and status='active';
  insert into public.allocation_changes(date,base_id,job_id,allocation_truck_id,kind,detail,note,created_by) values(d,b,job,line_.id,'truck_added','Added by tracking after departure',note_,auth.uid());
 end if;
 cases:=app.ct_answer_cases(k,line_.id,o.name,note_);
 return jsonb_build_object('ok',true,'date',d,'slot',slot_,'shift',s,'line',line_.id,'cases',cases);
end $$;

-- One answer for the chosen cases of one truck: checked, or sent to the supervisor.
create function public.ct_truck_cases(p jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare k uuid:=(p->>'truck')::uuid; op text:=p->>'op'; note_ text:=left(nullif(trim(p->>'note'),''),500); ids uuid[]; actor text:=app.ct_alert_worker(); n int;
begin
 if actor is null then raise exception 'Tracking work permission required'; end if;
 if note_ is null then raise exception 'Write what you found'; end if;
 if op not in ('checked','supervisor') then raise exception 'Choose what to do'; end if;
 select coalesce(array_agg(x::uuid),'{}') into ids from jsonb_array_elements_text(coalesce(p->'ids','[]')) x;
 perform 1 from app.ct_followup f where f.id=any(ids) for update;
 select count(*) into n from app.ct_followup f where f.id=any(ids) and f.truck=k and f.closed is null and app.base_ok(f.base);
 if n=0 or n<>cardinality(ids) then raise exception 'These cases changed. Refresh the page and try again'; end if;
 if op='checked' then
  if exists(select 1 from app.ct_followup f where f.id=any(ids) and f.kind in ('Temporary job','Customer delay')) then raise exception 'Open that case and finish it there'; end if;
  update app.ct_followup set closed=now(),owner_name=coalesce(owner_name,actor),acknowledged=coalesce(acknowledged,now()),detail=note_,updated=clock_timestamp() where id=any(ids);
 else
  update app.ct_followup set escalated=coalesce(escalated,now()),priority=greatest(priority,3),owner_name='Supervisor',department='Operations',handed=true,acknowledged=coalesce(acknowledged,now()),due=now()+interval '30 minutes',detail=note_,updated=clock_timestamp() where id=any(ids);
 end if;
 insert into app.ct_journal(object_id,kind,actor,note) select x,case op when 'checked' then 'close' else 'To supervisor' end,auth.uid(),note_ from unnest(ids) x;
 return jsonb_build_object('ok',true,'cases',n);
end $$;

-- Fuel, workshop or yard: the supervisor approves the movement and the open journey case is answered.
create function public.ct_approve_movement(p jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare k uuid:=(p->>'truck')::uuid; note_ text:=left(nullif(trim(p->>'note'),''),500); n int;
begin
 perform public.ct_track_action(jsonb_build_object('op','permit','truck',k,'purpose',p->>'purpose','due',p->>'due','note',note_));
 with shut as (update app.ct_followup f set closed=now(),updated=clock_timestamp(),owner_name=coalesce(f.owner_name,(select full_name from public.profiles where id=auth.uid())),detail=concat_ws(' · ',p->>'purpose',note_)
  where f.truck=k and f.closed is null and f.move_id is not null and f.kind not in ('Temporary job','Customer delay','Route check') returning f.id),
 j as (insert into app.ct_journal(object_id,kind,actor,note) select id,'Approved without a job',auth.uid(),note_ from shut returning 1) select count(*) into n from j;
 return jsonb_build_object('ok',true,'cases',n);
end $$;
revoke execute on function app.ct_running_shift(text,timestamptz),app.ct_alert_worker(),app.ct_answer_cases(uuid,uuid,text,text),app.ct_case(uuid,text,text,text,text,int,uuid,uuid,timestamptz) from public,anon,authenticated;
revoke execute on function public.ct_assign_job(jsonb),public.ct_truck_cases(jsonb),public.ct_approve_movement(jsonb) from public,anon;
grant execute on function public.ct_assign_job(jsonb),public.ct_truck_cases(jsonb),public.ct_approve_movement(jsonb) to authenticated;
