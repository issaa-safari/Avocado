-- Home is master data. Operating responsibility is an effective-dated dispatch record.
create table app.ct_base_event(
 id bigint generated always as identity primary key,
 truck uuid not null references public.trucks(id), day date not null,
 source text, destination text not null references public.bases(id),
 actor uuid, recorded_at timestamptz not null default clock_timestamp(),
 reason text not null check(length(trim(reason)) between 1 and 500), line uuid
);
create index ct_base_latest on app.ct_base_event(truck,day desc,id desc);
alter table app.ct_base_event enable row level security;
revoke all on app.ct_base_event from public,anon,authenticated;

insert into app.ct_base_event(truck,day,source,destination,reason,line)
select a.truck_id,a.date,lag(a.base_id,1,t.base_id) over(partition by a.truck_id order by a.date,a.created_at,a.id),
 a.base_id,'Existing allocation',a.id
from public.allocation_trucks a join public.trucks t on t.id=a.truck_id
join public.allocation_jobs j on j.id=a.job_id left join public.statuses s on s.id=j.status_id
where a.status='active' and coalesce(s.name,'') not in ('Cancelled','Replaced')
order by a.date,a.created_at,a.id;

create function app.ct_owner(k uuid,d date) returns text language sql stable set search_path='' as $$
 select coalesce((select destination from app.ct_base_event where truck=k and day<=d order by day desc,id desc limit 1),
 (select base_id from public.trucks where id=k))
$$;
create or replace function app.ct_fleet_roster(d date) returns table(truck uuid,base text,plate text,busy boolean)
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
 select t.id,coalesce(c.base_id,app.ct_owner(t.id,d)),t.plate,c.rank>1
 from public.trucks t left join chosen c on c.truck_id=t.id where t.active and t.merged_into_id is null
$$;

create function app.ct_assign_owner() returns trigger language plpgsql security definer set search_path='' as $$
declare src text;
begin
 if new.status<>'active' or (tg_op='UPDATE' and (old.status,old.truck_id,old.date,old.base_id,old.job_id)
  is not distinct from (new.status,new.truck_id,new.date,new.base_id,new.job_id)) then return new; end if;
 perform pg_advisory_xact_lock(hashtextextended('fleet/'||new.truck_id,0));
 src:=app.ct_owner(new.truck_id,new.date);
 -- The old confirm_moves path can replace another base's line within this save.
 if exists(select from public.allocation_trucks a where a.truck_id=new.truck_id and a.base_id<>new.base_id
   and a.date=new.date and a.status='replaced' and a.xmin=pg_current_xact_id()::xid)
 or (src is distinct from new.base_id and (exists(select from public.ct_side_work where truck_id=new.truck_id and state='open') or exists(select from public.trip_lines where truck_id=new.truck_id and on_road and base_id<>new.base_id)))
 or exists(select from public.bases b cross join lateral app.ct_unfinished_lines(b.id,new.date) u
   where b.active and b.id<>new.base_id and u.truck_id=new.truck_id and (u.on_road or u.state is distinct from 'available'))
 or exists(select from public.bases b cross join lateral app.ct_handover_carry(new.date,b.id,'1st') h
   where b.active and b.has_shifts and b.id<>new.base_id and h.truck_id=new.truck_id)
 then raise exception 'Another base still has work for this truck. Resolve it in Shift closing and confirm release first.'; end if;
 insert into app.ct_base_event(truck,day,source,destination,actor,reason,line)
 values(new.truck_id,new.date,src,new.base_id,auth.uid(),'Job allocation',new.id);
 return new;
end $$;
create trigger ct_assign_owner after insert or update on public.allocation_trucks for each row execute function app.ct_assign_owner();

create function public.ct_transfer_base(k uuid,d date,src text,dest text,memo text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if not coalesce(auth.uid() is not null and app.ct_sees('allocation') and app.base_ok(src) and app.base_ok(dest)
 and app.can_write_allocations(src,d) and app.can_write_allocations(dest,d) and src<>dest
 and exists(select from public.bases where active and id=dest),false) then raise exception 'Allocation access required at both bases';end if;
 if nullif(trim(memo),'') is null then raise exception 'Enter a transfer reason';end if;
 perform pg_advisory_xact_lock(hashtextextended('fleet/'||k,0));
 if exists(select from public.ct_side_work where truck_id=k and state='open') or exists(select from public.trip_lines where truck_id=k and on_road) then raise exception 'Finish open work first'; end if;
 if not exists(select from app.ct_fleet_roster(d) where truck=k and base=src and busy is null)
 then raise exception 'Truck assigned or base changed. Reload before transferring.';end if;
 insert into app.ct_base_event(truck,day,source,destination,actor,reason) values(k,d,src,dest,auth.uid(),trim(memo));
 return true;
end $$;

create function public.ct_base_summary(p_date date) returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not coalesce(auth.uid() is not null and app.ct_sees('allocation') and
 (app.has_perm('allocation.edit') or app.has_perm('allocation.view')),false) then
  -- Tracking may select an operating base for a job without viewing dispatch decisions.
  if coalesce(auth.uid() is not null and app.ct_sees('alerts') and app.has_perm('job_control'),false) then
   return (select coalesce(jsonb_agg(jsonb_build_object('id',r.truck,'base',r.base)),'[]'::jsonb)
    from app.ct_fleet_roster(p_date) r where app.base_ok(r.base));
  end if;
  raise exception 'Allocation access required';
 end if;
 return (select coalesce(jsonb_agg(jsonb_build_object('id',r.truck,'base',r.base,'assigned',r.busy is not null,
 'reason',case when e.day=p_date or e.reason not in ('yard','job') then e.reason end,
 'changes',(select jsonb_agg(to_jsonb(h) order by h.day desc,h.id desc) from
 (select x.id,x.day,x.source,x.destination,x.recorded_at,x.reason,p.full_name from app.ct_base_event x
 left join public.profiles p on p.id=x.actor where x.truck=r.truck and x.day<=p_date and x.source<>x.destination
 and app.base_ok(x.source) and app.base_ok(x.destination) order by x.day desc,x.id desc limit 30) h)
 )),'[]'::jsonb) from app.ct_fleet_roster(p_date) r left join lateral app.ct_fleet_last(r.truck,p_date) e on true
 where app.base_ok(r.base));
end $$;
revoke execute on function app.ct_owner(uuid,date),app.ct_assign_owner(),public.ct_transfer_base(uuid,date,text,text,text),public.ct_base_summary(date) from public,anon,authenticated;
grant execute on function public.ct_transfer_base(uuid,date,text,text,text),public.ct_base_summary(date) to authenticated;
-- A release at the sending base cannot clear the receiving base’s new assignment.
do $$ declare s text:=pg_get_functiondef('app.ct_unfinished_lines(text,date)'::regprocedure);
begin
 if strpos(s,'where x.truck_id=a.truck_id')=0 then raise exception 'Review unfinished work definition';end if;
 execute replace(replace(s,'where x.truck_id=a.truck_id','where x.base_id=b and x.truck_id=a.truck_id'),
 'where n.truck_id=a.truck_id','where n.base_id=b and n.truck_id=a.truck_id');
end $$;
