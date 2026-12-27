-- Append-only dispatch decisions. Date is an operating day, recorded_at is audit time.
create table app.ct_fleet_event(
 id uuid primary key default gen_random_uuid(),
 truck uuid not null references public.trucks(id),
 base text not null references public.bases(id),
 day date not null,
 reason text not null check(reason in ('yard','breakdown','accident','service','driver','job','parts','tyre','compliance','offroad','other')),
 notes text check(length(notes)<=500),
 expected date check(expected>=day),
 actor uuid not null,
 recorded_at timestamptz not null default clock_timestamp(),
 check(reason<>'other' or coalesce(length(trim(notes)),0)>0)
);
create index ct_fleet_by_day on app.ct_fleet_event(truck,day desc,recorded_at desc);
alter table app.ct_fleet_event enable row level security;
revoke all on app.ct_fleet_event from public,anon,authenticated;

create function app.ct_fleet_last(k uuid,d date) returns app.ct_fleet_event
language sql stable set search_path='' as $$
 select e from app.ct_fleet_event e where truck=k and day<=d order by day desc,recorded_at desc limit 1
$$;

-- A new job and a workshop decision must serialize, including assignments made from Alerts.
create function app.ct_guard_fleet() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.status='active' and (tg_op='INSERT' or (new.truck_id,new.date,new.job_id,new.status) is distinct from (old.truck_id,old.date,old.job_id,old.status)) then
  perform pg_advisory_xact_lock(hashtextextended('fleet/'||new.truck_id,0));
  if (app.ct_fleet_last(new.truck_id,new.date)).reason not in ('yard','job') then
   raise exception 'Truck % is unavailable. Mark it available in Truck allocation first.',(select plate from public.trucks where id=new.truck_id);
  end if;
 end if;
 return new;
end $$;
create trigger ct_guard_fleet after insert or update on public.allocation_trucks for each row execute function app.ct_guard_fleet();

-- Prefer actual assignments over home base for visiting trucks. Never expose another base's notes.
create function app.ct_fleet_roster(d date) returns table(truck uuid,base text,plate text,busy boolean)
language sql stable set search_path='' as $$
 with work as (
 select a.truck_id,a.base_id,1 rank from public.allocation_trucks a join public.allocation_jobs j on j.id=a.job_id
 left join public.statuses s on s.id=j.status_id
 where a.date=d and a.status='active' and coalesce(s.name,'') not in ('Cancelled','Replaced')
 union all
 select u.truck_id,b.id,2 from public.bases b cross join lateral app.ct_unfinished_lines(b.id,d) u
 where b.active and (u.on_road or u.state is distinct from 'available')
 union all
 select h.truck_id,b.id,3 from public.bases b cross join lateral app.ct_handover_carry(d,b.id,'1st') h where b.active and b.has_shifts
 ), chosen as (select distinct on (truck_id) * from work order by truck_id,rank,base_id)
 select t.id,coalesce(c.base_id,t.base_id,(select a.base_id from public.allocation_trucks a where a.truck_id=t.id and a.date<=d and a.status='active' order by a.date desc limit 1)),t.plate,c.rank>1
 from public.trucks t left join chosen c on c.truck_id=t.id where t.active and t.merged_into_id is null
$$;

create function public.ct_fleet_board(p_base text,p_date date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if not coalesce(auth.uid() is not null and app.base_ok(p_base) and app.ct_sees('allocation')
 and (app.has_perm('allocation.view') or app.has_perm('allocation.edit')),false) then raise exception 'Allocation access required';end if;
 return (select coalesce(jsonb_agg(jsonb_build_object('id',r.truck,'plate',r.plate,'carry',r.busy,
  'version',e.id,'reason',case when e.day=p_date or e.reason not in ('yard','job') then e.reason end,
  'since',e.day,'notes',case when e.base=p_base then e.notes end,'expected',e.expected,
  'history',(select jsonb_agg(to_jsonb(h) order by h.day desc,h.recorded_at desc) from
   (select x.day,x.reason,x.notes,x.expected,x.recorded_at,p.full_name from app.ct_fleet_event x left join public.profiles p on p.id=x.actor
    where x.truck=r.truck and x.base=p_base and x.day<=p_date order by x.day desc,x.recorded_at desc limit 30) h)
 ) order by r.plate),'[]'::jsonb) from app.ct_fleet_roster(p_date) r left join lateral app.ct_fleet_last(r.truck,p_date) e on true where r.base=p_base);
end $$;

create function public.ct_fleet_save(p_base text,p_date date,k uuid,why text,memo text,due_date date,seen uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare prev app.ct_fleet_event;
begin
 if not coalesce(auth.uid() is not null and app.can_write_allocations(p_base,p_date) and app.ct_sees('allocation'),false) then raise exception 'Allocation edit access required';end if;
 perform pg_advisory_xact_lock(hashtextextended('fleet/'||k,0));
 if not exists(select from app.ct_fleet_roster(p_date) r where r.truck=k and r.base=p_base and not coalesce(r.busy,false))
 or exists(select from public.allocation_trucks where truck_id=k and date=p_date and status='active') then raise exception 'Truck assigned or outside this base. Refresh the board.';end if;
 prev:=app.ct_fleet_last(k,p_date);
 if prev.id is distinct from seen then raise exception 'Reason changed. Reload before saving.';end if;
 if why='job' and prev.reason not in ('yard','job') then raise exception 'Mark available first';end if;
 if why='other' and nullif(trim(memo),'') is null then raise exception 'Specify the reason in Notes';end if;
 if due_date<p_date then raise exception 'Return date precedes the allocation day';end if;
 if why not in ('yard','job') and exists(select from public.allocation_trucks a where a.truck_id=k and a.status='active' and a.date>p_date
 and not exists(select from app.ct_fleet_event e where e.truck=k and e.day>p_date and e.day<=a.date and e.reason='yard')) then raise exception 'Review the later allocation before marking unavailable';end if;
 insert into app.ct_fleet_event(truck,base,day,reason,notes,expected,actor)
 values(k,p_base,p_date,why,nullif(trim(memo),''),case when why not in ('yard','job') then due_date end,auth.uid());
 return public.ct_fleet_board(p_base,p_date);
end $$;
revoke execute on function app.ct_fleet_last(uuid,date), app.ct_fleet_roster(date), app.ct_guard_fleet(),public.ct_fleet_board(text,date),public.ct_fleet_save(text,date,uuid,text,text,date,uuid) from public,anon,authenticated;
grant execute on function public.ct_fleet_board(text,date),public.ct_fleet_save(text,date,uuid,text,text,date,uuid) to authenticated;
