-- One system: the administrator chooses which pages each person sees. The same choice limits what the
-- database returns, so a hidden page cannot be read by asking for its data directly.
-- pages is null = the pages that belong to the person's permissions, so existing accounts keep working.
alter table public.profiles add column pages text[];
alter table public.profiles add constraint profiles_pages_known check
 (pages <@ array['today','allocation','shift','unfinished','map','delays','jobs','alerts','daily','reports','registers','staff']);

-- Same rules as public/access.mjs; tests/database.mjs compares the two for every role.
create or replace function app.ct_sees(p_page text) returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce((select p.active and case
   when p.pages is not null then p_page=any(p.pages)
   when p_page in ('map','jobs') then p.permissions && array['dashboard','allocation.view']
   when p_page in ('delays','alerts') then 'dashboard'=any(p.permissions)
   when p_page in ('daily','reports') then p.permissions && array['reports','dashboard','history','users']
   else true end
  from public.profiles p where p.id=(select auth.uid())),false)
$$;
create or replace function app.ct_sees_tracking() returns boolean
language sql stable security definer set search_path='' as $$
 select app.ct_sees('map') or app.ct_sees('jobs') or app.ct_sees('delays') or app.ct_sees('alerts')
$$;
revoke all on function app.ct_sees(text),app.ct_sees_tracking() from public,anon;
grant execute on function app.ct_sees(text),app.ct_sees_tracking() to authenticated;

-- Truck locations, movements and site visits: only with a tracking page.
alter policy gps_daily_read on public.gps_daily using ((select app.ct_sees_tracking()));
alter policy gps_events_read on public.gps_events using ((select app.ct_sees_tracking()));
alter policy gps_geofences_read on public.gps_geofences using ((select app.ct_sees_tracking()));
alter policy gps_last_position_read on public.gps_last_position using ((select app.ct_sees_tracking()));
alter policy gps_stops_read on public.gps_stops using ((select app.ct_sees_tracking()));
alter policy gps_trips_read on public.gps_trips using ((select app.ct_sees_tracking()));
alter policy site_visits_read on public.site_visits using ((select app.ct_sees_tracking()));

-- Allocations and shift records: only for the person's own bases.
alter policy allocation_jobs_read on public.allocation_jobs using (app.can_read_date(date) and app.base_ok(base_id));
alter policy allocation_trucks_read on public.allocation_trucks using (app.can_read_date(date) and app.base_ok(base_id));
alter policy allocation_saves_read on public.allocation_saves using (app.can_read_date(date) and app.base_ok(base_id));
alter policy allocation_changes_read on public.allocation_changes using (app.can_read_date(date) and app.base_ok(base_id));
alter policy shift_reports_read on public.shift_reports using (app.can_read_date(date) and app.base_ok(base_id));
alter policy trip_lines_read on public.trip_lines using (app.can_read_date(date) and app.base_ok(base_id));
alter policy truck_steps_read on public.truck_steps using (app.can_read_date(date) and app.base_ok(base_id));

create or replace function app.ct_can_read_daily(b text,d date) returns boolean
language sql stable security definer set search_path='' as $$
 select app.base_ok(b) and app.can_read_date(d) and app.ct_sees('daily') and (app.has_perm('reports') or app.has_perm('dashboard') or app.has_perm('history') or app.has_perm('users'))
$$;

create or replace function public.ct_staff_list() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if not app.has_perm('users') then raise exception 'Not authorized'; end if;
 return coalesce((select jsonb_agg(jsonb_build_object('id',u.id,'email',u.email,'full_name',p.full_name,'active',coalesce(p.active,false),'permissions',coalesce(p.permissions,'{}'),'pages',p.pages,
  'bases',coalesce(p.bases,'{}'),'all_bases',coalesce(p.all_bases,false),'must_change_password',coalesce(p.must_change_password,false),'ready',p.id is not null) order by p.full_name nulls first,u.email)
  from auth.users u left join public.profiles p on p.id=u.id),'[]'::jsonb);
end $$;
create or replace function public.ct_staff_save(p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare k uuid:=(p->>'id')::uuid; who text:=nullif(trim(p->>'full_name'),''); perms text[]; bs text[]; pg text[]; everywhere boolean:=coalesce((p->>'all_bases')::boolean,false); on_ boolean:=coalesce((p->>'active')::boolean,true);
begin
 if not app.has_perm('users') then raise exception 'Not authorized'; end if;
 if who is null then raise exception 'Enter the full name'; end if;
 select coalesce(array_agg(x),'{}') into perms from jsonb_array_elements_text(coalesce(p->'permissions','[]')) x;
 select coalesce(array_agg(x),'{}') into bs from jsonb_array_elements_text(coalesce(p->'bases','[]')) x;
 if jsonb_typeof(p->'pages')='array' then select coalesce(array_agg(distinct x),'{}') into pg from jsonb_array_elements_text(p->'pages') x; end if;
 if on_ and cardinality(perms)=0 and not coalesce(pg && array['shift','unfinished','map','delays','jobs','alerts','registers'],false) then raise exception 'Choose at least one page'; end if;
 if on_ and not everywhere and cardinality(bs)=0 then raise exception 'Choose at least one base'; end if;
 if k=auth.uid() and (not on_ or not 'users'=any(perms)) then raise exception 'You cannot remove your own administrator access'; end if;
 if not exists(select 1 from auth.users u where u.id=k) then raise exception 'Account not found'; end if;
 insert into public.profiles(id,full_name,email,active,permissions,pages,bases,all_bases,must_change_password)
 values(k,who,(select u.email from auth.users u where u.id=k),on_,perms,pg,bs,everywhere,coalesce((p->>'temporary_password')::boolean,false))
 on conflict(id) do update set full_name=excluded.full_name,active=excluded.active,permissions=excluded.permissions,pages=excluded.pages,bases=excluded.bases,all_bases=excluded.all_bases,
  must_change_password=profiles.must_change_password or excluded.must_change_password;
 return jsonb_build_object('ok',true);
end $$;
