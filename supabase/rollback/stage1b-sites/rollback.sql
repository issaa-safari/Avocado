-- Rollback for Stage 1B (migration 20261222000100_sites.sql). Run in one transaction.
-- Nothing is deleted: the new tables move to schema rollback_stage1b_sites, and a copy of
-- client_geofences (with role and free hours per site) is kept there before the columns go.
-- Refuses to run if any site has more than one client: the old rule allowed only one, so decide
-- which link to keep (remove the others on "Sites and clients") and run it again.
begin;

do $$
declare bad text;
begin
  select string_agg(g.wialon_geofence_id::text || ' (' || g.n || ' clients)', ', ')
    into bad
    from (select wialon_geofence_id, count(*) n from public.client_geofences group by 1 having count(*) > 1) g;
  if bad is not null then
    raise exception 'Rollback stopped: these sites have more than one client: %. Keep one link per site, then run again.', bad;
  end if;
end $$;

create schema if not exists rollback_stage1b_sites;
revoke all on schema rollback_stage1b_sites from public, anon, authenticated;

-- 1. The view and functions
drop view public.client_site_visits;
drop function public.site_overlaps(int);
drop function app.truck_day_clients(uuid, date);
drop function app.geofence_area_m2(text, int, jsonb);

create view public.client_site_visits with (security_invoker = true) as
select v.id, v.truck_id, k.plate, k.base_id, v.geofence_id, v.geofence_name, v.site_type,
       v.arrived_at, v.left_at, v.hours, v.ongoing,
       (v.arrived_at at time zone 'Africa/Nairobi')::date as arrived_date,
       c.id as client_id, c.name as client_name, c.free_hours,
       greatest(v.hours - c.free_hours, 0)::numeric(7,2) as hours_over
  from public.site_visits v
  join public.trucks k on k.id = v.truck_id
  left join public.client_geofences g on g.wialon_geofence_id = v.geofence_id
  left join public.clients c on c.id = g.client_id;
grant select on public.client_site_visits to authenticated, service_role;

-- 2. client_geofences back to one client per site (copy kept first)
create table rollback_stage1b_sites.client_geofences as select * from public.client_geofences;
drop index public.client_geofences_site_idx;
alter table public.client_geofences drop constraint client_geofences_client_site_key;
alter table public.client_geofences add constraint client_geofences_wialon_geofence_id_key unique (wialon_geofence_id);
alter table public.client_geofences drop column role, drop column free_hours;

-- 3. New tables kept, out of the app's way
alter table public.place_geofences  set schema rollback_stage1b_sites;
alter table public.site_settings    set schema rollback_stage1b_sites;
alter table public.visit_decisions  set schema rollback_stage1b_sites;

commit;
