-- Work that outlives its day or shift: unfinished jobs of any age, secondary work across
-- shifts, incoming handover confirmation, staff accounts. Additive; no record is rewritten.

-- ---- Handover carries forward even when the earlier shift was never closed --------------
create or replace function app.ct_handover_carry(d date,b text,s text) returns setof public.ct_shift_handover
language sql stable security definer set search_path='' as $$
 select h.* from (
  select distinct on (h.truck_id) h.* from public.ct_shift_handover h
  where app.shift_key(h.date,h.shift)<app.shift_key(d,s)
  order by h.truck_id,app.shift_key(h.date,h.shift) desc,h.reported_at desc
 ) h where h.base_id=b and h.state<>'available'
 and not exists(select 1 from public.allocation_trucks a where a.truck_id=h.truck_id and a.date=d and a.base_id<>b and a.status='active')
 -- Work finished, cancelled or handed to another truck since the handover no longer carries.
 and not exists(select 1 from public.allocation_trucks a where a.id=h.allocation_truck_id and a.finished_at>=h.reported_at and a.moved_to_line is null)
$$;
revoke all on function app.ct_handover_carry(date,text,text) from public,anon,authenticated;

-- ---- Secondary work that stays open while the main job stays reserved ------------------
create table public.ct_side_work (
 id uuid primary key default gen_random_uuid(),
 base_id text not null references public.bases(id), truck_id uuid not null references public.trucks(id),
 allocation_truck_id uuid references public.allocation_trucks(id) on delete set null,
 started_date date not null, started_shift text not null,
 ethos_customer text, customer_name text, ethos_consignee text,
 job_file text, file_state text not null check(file_state in ('linked','none_yet','not_sure')),
 route text, remarks text,
 state text not null default 'open' check(state in ('open','done','cancelled')),
 finished_date date, finished_shift text, finished_note text,
 trip_line_id uuid references public.trip_lines(id) on delete set null,
 created_by uuid, created_by_name text, created_at timestamptz not null default now(),
 finished_by uuid, finished_by_name text, finished_at timestamptz,
 check((state='open')=(finished_at is null)), check(ethos_customer is not null or ethos_consignee is not null)
);
create unique index ct_side_work_one_open on public.ct_side_work(truck_id) where state='open';
create index ct_side_work_base on public.ct_side_work(base_id,started_date desc);
alter table public.ct_side_work enable row level security;
revoke all on public.ct_side_work from public,anon,authenticated;
create trigger audit after insert or update or delete on public.ct_side_work for each row execute function app.audit();

create or replace function app.ct_side_work_blocks_release() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if new.state='available' and exists(select 1 from public.ct_side_work w where w.truck_id=new.truck_id and w.state='open'
  and app.shift_key(w.started_date,w.started_shift)<=app.shift_key(new.date,new.shift)) then
  raise exception 'Secondary work is still open. Finish or cancel it before making the truck available';
 end if;
 return new;
end $$;
create trigger ct_side_work_blocks_release before insert or update of state on public.ct_shift_handover
 for each row execute function app.ct_side_work_blocks_release();

create or replace function app.ct_shift_expected(d date,b text,s text) returns table(truck_id uuid, allocation_truck_id uuid)
language sql stable security definer set search_path='' as $$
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
$$;
revoke all on function app.ct_shift_expected(date,text,text) from public,anon,authenticated;

create or replace function app.ct_check_open_shift(b text,d date,s text) returns void
language plpgsql stable security definer set search_path='' as $$
begin
 if auth.uid() is null or d is null or not app.can_write_shift(b,d) or not app.shift_ok(b,s) or d>app.today() then raise exception 'Shift entry is not authorized'; end if;
 if app.base_has_shifts(b) and (s not in ('1st','2nd','3rd') or now()<app.ct_shift_start(d,s)) then raise exception 'This shift has not started (East Africa Time)'; end if;
 if exists(select 1 from public.shift_reports r where r.date=d and r.base_id=b and r.shift=s and r.closed_at is not null) then raise exception 'This shift is closed. Reopen it first'; end if;
end $$;
revoke all on function app.ct_check_open_shift(text,date,text) from public,anon,authenticated;

create or replace function public.ct_side_work_start(p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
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
end $$;

-- Completed secondary work is counted once, in the shift that finished it.
create or replace function public.ct_side_work_finish(p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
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
end $$;

-- ---- Unfinished jobs of any age ----------------------------------------------------------
create or replace function app.ct_unfinished_lines(b text,before date)
returns table(line_id uuid,truck_id uuid,date date,slot text,job_id uuid,state text,state_at timestamptz,remarks text,on_road boolean)
language sql stable security definer set search_path='' as $$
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
$$;
revoke all on function app.ct_unfinished_lines(text,date) from public,anon,authenticated;

alter table public.allocation_trucks drop constraint allocation_trucks_finished_how_check;
alter table public.allocation_trucks add constraint allocation_trucks_finished_how_check check(finished_how in ('yard','moved','job_completed','cancelled'));

-- Older dates are normally locked for staff. Ending unfinished work is allowed, with a reason and a record.
create or replace function public.ct_finish_work(p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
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
end $$;

-- ---- The incoming shift confirms what it received ----------------------------------------
create table public.ct_handover_receipt (
 date date not null, base_id text not null references public.bases(id), shift text not null,
 items jsonb not null, note text, confirmed_at timestamptz not null default now(), confirmed_by uuid, confirmed_by_name text,
 primary key(date,base_id,shift)
);
alter table public.ct_handover_receipt enable row level security;
revoke all on public.ct_handover_receipt from public,anon,authenticated;
create or replace function public.ct_confirm_handover(p_base text,p_date date,p_shift text,p_note text default null) returns jsonb
language plpgsql security definer set search_path='' as $$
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
end $$;

create or replace function public.ct_continuity_context(p_base text,p_date date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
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
end $$;

-- ---- Trips and containers are counted separately ------------------------------------------
-- Two containers on one truck are one trip. When only one number is given both are equal, as before.
do $$
declare src text:=pg_get_functiondef('public.save_trip_lines(jsonb)'::regprocedure); was text:='when ''containers'' then coalesce(x.units, x.trips_in)::int';
begin
 if position(was in src)=0 then raise exception 'save_trip_lines is not the expected version'; end if;
 execute replace(src,was,'when ''containers'' then coalesce(nullif(x.trips_in, 0), x.units, 0)::int');
end $$;

-- ---- Staff accounts --------------------------------------------------------------------------
alter table public.profiles add column must_change_password boolean not null default false;
create or replace function public.ct_staff_list() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if not app.has_perm('users') then raise exception 'Not authorized'; end if;
 return coalesce((select jsonb_agg(jsonb_build_object('id',u.id,'email',u.email,'full_name',p.full_name,'active',coalesce(p.active,false),'permissions',coalesce(p.permissions,'{}'),
  'bases',coalesce(p.bases,'{}'),'all_bases',coalesce(p.all_bases,false),'must_change_password',coalesce(p.must_change_password,false),'ready',p.id is not null) order by p.full_name nulls first,u.email)
  from auth.users u left join public.profiles p on p.id=u.id),'[]'::jsonb);
end $$;
create or replace function public.ct_staff_save(p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare k uuid:=(p->>'id')::uuid; who text:=nullif(trim(p->>'full_name'),''); perms text[]; bs text[]; everywhere boolean:=coalesce((p->>'all_bases')::boolean,false); on_ boolean:=coalesce((p->>'active')::boolean,true);
begin
 if not app.has_perm('users') then raise exception 'Not authorized'; end if;
 if who is null then raise exception 'Enter the full name'; end if;
 select coalesce(array_agg(x),'{}') into perms from jsonb_array_elements_text(coalesce(p->'permissions','[]')) x;
 select coalesce(array_agg(x),'{}') into bs from jsonb_array_elements_text(coalesce(p->'bases','[]')) x;
 if on_ and cardinality(perms)=0 then raise exception 'Choose a role'; end if;
 if on_ and not everywhere and cardinality(bs)=0 then raise exception 'Choose at least one base'; end if;
 if k=auth.uid() and (not on_ or not 'users'=any(perms)) then raise exception 'You cannot remove your own administrator access'; end if;
 if not exists(select 1 from auth.users u where u.id=k) then raise exception 'Account not found'; end if;
 insert into public.profiles(id,full_name,email,active,permissions,bases,all_bases,must_change_password)
 values(k,who,(select u.email from auth.users u where u.id=k),on_,perms,bs,everywhere,coalesce((p->>'temporary_password')::boolean,false))
 on conflict(id) do update set full_name=excluded.full_name,active=excluded.active,permissions=excluded.permissions,bases=excluded.bases,all_bases=excluded.all_bases,
  must_change_password=profiles.must_change_password or excluded.must_change_password;
 return jsonb_build_object('ok',true);
end $$;
create or replace function public.ct_password_changed() returns void
language sql security definer set search_path='' as $$ update public.profiles set must_change_password=false where id=auth.uid() and must_change_password $$;

revoke all on function public.ct_side_work_start(jsonb),public.ct_side_work_finish(jsonb),public.ct_finish_work(jsonb),public.ct_confirm_handover(text,date,text,text),
 public.ct_continuity_context(text,date),public.ct_staff_list(),public.ct_staff_save(jsonb),public.ct_password_changed(),app.ct_side_work_blocks_release() from public,anon,authenticated;
grant execute on function public.ct_side_work_start(jsonb),public.ct_side_work_finish(jsonb),public.ct_finish_work(jsonb),public.ct_confirm_handover(text,date,text,text),
 public.ct_continuity_context(text,date),public.ct_staff_list(),public.ct_staff_save(jsonb),public.ct_password_changed() to authenticated;
