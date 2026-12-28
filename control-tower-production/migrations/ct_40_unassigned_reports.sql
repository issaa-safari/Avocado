-- A closed shift retains the unassigned list even if dispatch later moves a truck.
create table app.ct_unassigned_snapshot(
 report uuid primary key references public.shift_reports(id) on delete cascade,
 closed_at timestamptz not null, trucks jsonb not null
);
alter table app.ct_unassigned_snapshot enable row level security;
revoke all on app.ct_unassigned_snapshot from public,anon,authenticated;

create function app.ct_unassigned(b text,d date,s text) returns jsonb
language sql stable security definer set search_path='' as $$
 with working as (
  select truck_id from app.ct_shift_expected(d,b,s) where s is not null
  union all select truck_id from public.trip_lines where base_id=b and date=d and shift=s
  union all select truck_id from public.ct_shift_handover where base_id=b and date=d and shift=s
 )
 select coalesce(jsonb_agg(jsonb_build_object('id',r.truck,'plate',r.plate,'reason',e.reason,
 'notes',case when e.base=b then e.notes end,'expected',e.expected,'since',e.day) order by r.plate),'[]'::jsonb)
 from app.ct_fleet_roster(d) r left join lateral app.ct_fleet_last(r.truck,d) e
 on e.day=d or e.reason not in ('yard','job')
 where r.base=b and r.busy is null and (s is null or not exists(select from working w where w.truck_id=r.truck))
$$;

create function app.ct_freeze_unassigned() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.closed_at is not null and (tg_op='INSERT' or old.closed_at is distinct from new.closed_at) then
  insert into app.ct_unassigned_snapshot(report,closed_at,trucks)
  values(new.id,new.closed_at,app.ct_unassigned(new.base_id,new.date,new.shift))
  on conflict(report) do update set closed_at=excluded.closed_at,trucks=excluded.trucks;
 end if;
 return new;
end $$;
create trigger ct_freeze_unassigned after insert or update of closed_at on public.shift_reports
for each row execute function app.ct_freeze_unassigned();

create function public.ct_report_unassigned(p_base text,p_date date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if not coalesce(auth.uid() is not null and app.base_ok(p_base) and app.can_read_date(p_date)
 and ((app.ct_sees('reports') and (app.has_perm('reports') or app.has_perm('dashboard') or app.has_perm('history') or app.has_perm('users')))
 or (app.ct_sees('shift') and (app.has_perm('shift.enter') or app.has_perm('shift.close') or app.has_perm('shift.reopen') or app.has_perm('allocation.view')))
 or (app.ct_sees('allocation') and (app.has_perm('allocation.edit') or app.has_perm('allocation.view')))),false)
 then raise exception 'Report access required';end if;
 return jsonb_build_object('current',app.ct_unassigned(p_base,p_date,null),
 'closed',(select jsonb_object_agg(r.shift,f.trucks) from public.shift_reports r
 join app.ct_unassigned_snapshot f on f.report=r.id and f.closed_at=r.closed_at
 where r.base_id=p_base and r.date=p_date));
end $$;
revoke execute on function app.ct_unassigned(text,date,text),app.ct_freeze_unassigned(),public.ct_report_unassigned(text,date) from public,anon,authenticated;
grant execute on function public.ct_report_unassigned(text,date) to authenticated;
