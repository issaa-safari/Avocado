-- GPS site types set by hand (approved 16/12/2026).
--  * Port, SGR and Naivasha dry port sites are loading sites, not yards. Our yards stay yards.
--  * gps_geofences.type_locked: a type set by hand; the GPS sync no longer changes it back
--    (the name rule is used only for sites it has not seen before), and visits take the site's
--    stored type.
--  * Old types are saved in app.site_type_undo first, so the change can be undone.
--  * places.wialon_geofence_id: the GPS site of a place. A job starting at a place that is a yard
--    (Autoport CFS) treats that site as its loading site for that job.
--  * GPS sync tables are no longer written to the audit log (people's changes only). Old audit
--    rows are kept.

-- ---------------------------------------------------------------------------
-- 1. Stop auditing the GPS sync tables (before the relabel below, so it is not logged either)
-- ---------------------------------------------------------------------------
drop trigger if exists audit on public.gps_daily;
drop trigger if exists audit on public.site_visits;
drop trigger if exists audit on public.gps_events;
drop trigger if exists audit on public.gps_last_position;
drop trigger if exists audit on public.gps_sync_log;

-- ---------------------------------------------------------------------------
-- 2. Lock flag and undo copy
-- ---------------------------------------------------------------------------
alter table public.gps_geofences add column type_locked boolean not null default false;

create table app.site_type_undo (
  id         bigint generated always as identity primary key,
  batch      text not null,
  kind       text not null check (kind in ('geofence', 'visit')),
  row_id     uuid not null,
  wialon_id  bigint,
  old_type   text not null,
  old_locked boolean,
  new_type   text not null,
  saved_at   timestamptz not null default now()
);
comment on table app.site_type_undo is
  'Old GPS site types before a change by hand. Undo a batch: set gps_geofences/site_visits back to old_type for its rows.';

-- ---------------------------------------------------------------------------
-- 3. The change: 6 sites to loading; the 3 own yards and PORTSIDE YARD (until confirmed) stay yards.
--    All 10 are locked. Matched by Wialon geofence id and checked by name.
-- ---------------------------------------------------------------------------
create temporary table site_change (wialon_id bigint primary key, name text not null, new_type text not null) on commit drop;
insert into site_change values
  (2,  'KILINDI HABOUR', 'loading'),
  (29, 'PORT - TERMINAL', 'loading'),
  (10, 'Port Gate1', 'loading'),
  (31, 'Port Kilindini Road%', 'loading'),
  (30, 'RAIL - SGR Freight Station, Port Reitz%', 'loading'),
  (5,  'INLAND DRY PORT - Naivasha', 'loading'),
  (6,  'NFT YARD', 'yard'),
  (13, 'NEW YARD', 'yard'),
  (34, 'Autoport CFS', 'yard'),
  (1,  'PORTSIDE YARD', 'yard');

-- only on a database that has these geofences (production); a fresh database has none
insert into app.site_type_undo (batch, kind, row_id, wialon_id, old_type, old_locked, new_type)
select '2026-12-16 site types', 'geofence', g.id, g.wialon_id, g.site_type, g.type_locked, c.new_type
  from public.gps_geofences g join site_change c on c.wialon_id = g.wialon_id and g.name like c.name;

insert into app.site_type_undo (batch, kind, row_id, wialon_id, old_type, new_type)
select '2026-12-16 site types', 'visit', v.id, v.geofence_id, v.site_type, c.new_type
  from public.site_visits v
  join public.gps_geofences g on g.wialon_id = v.geofence_id
  join site_change c on c.wialon_id = g.wialon_id and g.name like c.name
 where v.site_type is distinct from c.new_type;

update public.gps_geofences g
   set site_type = c.new_type, type_locked = true, updated_at = now()
  from site_change c
 where c.wialon_id = g.wialon_id and g.name like c.name;

update public.site_visits v
   set site_type = g.site_type
  from public.gps_geofences g
 where g.wialon_id = v.geofence_id and g.type_locked and g.site_type <> 'other'
   and v.site_type is distinct from g.site_type;

-- ---------------------------------------------------------------------------
-- 4. A place's GPS site (Autoport CFS: a yard that is the loading site for jobs starting there)
-- ---------------------------------------------------------------------------
alter table public.places add column wialon_geofence_id bigint;
comment on column public.places.wialon_geofence_id is
  'GPS site of this place. For a job starting here, this site counts as the loading site, even if it is a yard.';
update public.places p set wialon_geofence_id = 34
 where app.normalize_name(p.name) = app.normalize_name('AUTOPORTS CFS')
   and exists (select 1 from public.gps_geofences g where g.wialon_id = 34 and g.name = 'Autoport CFS');

-- ---------------------------------------------------------------------------
-- 5. Sync keeps locked types; visits take the stored type
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.gps_ingest(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  r        record;
  v_id     uuid;
  v_type   text;
  n_daily  int := 0;
  n_visits int := 0;
  n_events int := 0;
  n_pos    int := 0;
  n_skip   int := 0;
begin
  -- geofences
  insert into public.gps_geofences (wialon_id, name, site_type)
  select (g ->> 'id')::bigint, g ->> 'name', app.geofence_site_type(g ->> 'name')
    from jsonb_array_elements(coalesce(p -> 'geofences', '[]')) g
  on conflict (wialon_id) do update
     set name = excluded.name,
         site_type = case when gps_geofences.type_locked then gps_geofences.site_type else excluded.site_type end,
         updated_at = now()
   where gps_geofences.name is distinct from excluded.name
      or (not gps_geofences.type_locked and gps_geofences.site_type is distinct from excluded.site_type);

  -- daily figures
  for r in
    select t.id as truck_id, (d ->> 'date')::date as date,
           round(coalesce((d ->> 'km')::numeric, 0), 1) as km,
           round(coalesce((d ->> 'driving_hours')::numeric, 0), 2) as driving_hours,
           round(coalesce((d ->> 'engine_hours')::numeric, 0), 2) as engine_hours,
           round(coalesce((d ->> 'idle_hours')::numeric, 0), 2) as idle_hours,
           coalesce((d ->> 'max_speed')::numeric, 0)::int as max_speed,
           (d ->> 'first_move')::timestamptz as first_move,
           (d ->> 'last_move')::timestamptz as last_move,
           round(coalesce((d ->> 'night_km')::numeric, 0), 1) as night_km
      from jsonb_array_elements(coalesce(p -> 'daily', '[]')) d
      join public.trucks t on t.wialon_unit_id = d ->> 'unit' and t.merged_into_id is null
  loop
    insert into public.gps_daily as g (truck_id, date, km, driving_hours, engine_hours, idle_hours, max_speed,
                                      first_move, last_move, night_km)
    values (r.truck_id, r.date, r.km, r.driving_hours, r.engine_hours, r.idle_hours, r.max_speed,
            r.first_move, r.last_move, r.night_km)
    on conflict (truck_id, date) do update set
      km = excluded.km, driving_hours = excluded.driving_hours, engine_hours = excluded.engine_hours,
      idle_hours = excluded.idle_hours, max_speed = excluded.max_speed, first_move = excluded.first_move,
      last_move = excluded.last_move, night_km = excluded.night_km
    where (g.km, g.driving_hours, g.engine_hours, g.idle_hours, g.max_speed, g.first_move, g.last_move, g.night_km)
          is distinct from
          (excluded.km, excluded.driving_hours, excluded.engine_hours, excluded.idle_hours, excluded.max_speed,
           excluded.first_move, excluded.last_move, excluded.night_km);
    n_daily := n_daily + 1;
  end loop;

  -- site visits (customer, loading, yard, border; 15 minutes or more once merged)
  for r in
    select t.id as truck_id, (v ->> 'geofence_id')::bigint as geofence_id, v ->> 'geofence_name' as geofence_name,
           (v ->> 'arrived_at')::timestamptz as arrived_at, (v ->> 'left_at')::timestamptz as left_at,
           coalesce((v ->> 'ongoing')::boolean, false) as ongoing
      from jsonb_array_elements(coalesce(p -> 'visits', '[]')) v
      join public.trucks t on t.wialon_unit_id = v ->> 'unit' and t.merged_into_id is null
     order by 1, 2, 4
  loop
    -- the site's stored type (set by hand when locked); the name rule only for a site not seen yet
    v_type := coalesce((select g.site_type from public.gps_geofences g where g.wialon_id = r.geofence_id),
                       app.geofence_site_type(r.geofence_name));
    if v_type = 'other' or r.left_at < r.arrived_at then
      n_skip := n_skip + 1;
      continue;
    end if;
    select s.id into v_id
      from public.site_visits s
     where s.truck_id = r.truck_id and s.geofence_id = r.geofence_id
       and s.arrived_at <= r.left_at + interval '10 minutes'
       and s.left_at >= r.arrived_at - interval '10 minutes'
     order by s.arrived_at
     limit 1;
    if v_id is null then
      insert into public.site_visits (truck_id, geofence_id, geofence_name, site_type, arrived_at, left_at, hours, ongoing)
      values (r.truck_id, r.geofence_id, r.geofence_name, v_type, r.arrived_at, r.left_at,
              round((extract(epoch from r.left_at - r.arrived_at) / 3600)::numeric, 2), r.ongoing);
    else
      update public.site_visits s set
        arrived_at    = least(s.arrived_at, r.arrived_at),
        left_at       = greatest(s.left_at, r.left_at),
        hours         = round((extract(epoch from greatest(s.left_at, r.left_at) - least(s.arrived_at, r.arrived_at)) / 3600)::numeric, 2),
        ongoing       = case when r.left_at >= s.left_at then r.ongoing else s.ongoing end,
        geofence_name = r.geofence_name,
        site_type     = v_type
      where s.id = v_id
        and (s.arrived_at, s.left_at, s.ongoing, s.geofence_name, s.site_type) is distinct from
            (least(s.arrived_at, r.arrived_at), greatest(s.left_at, r.left_at),
             case when r.left_at >= s.left_at then r.ongoing else s.ongoing end, r.geofence_name, v_type);
    end if;
    n_visits := n_visits + 1;
  end loop;
  -- pieces shorter than 15 minutes that never grew into a real visit
  delete from public.site_visits s
   where s.hours < 0.25 and not s.ongoing
     and s.left_at < coalesce((p -> 'run' ->> 'to')::timestamptz, now()) - interval '1 hour'
     and s.arrived_at >= coalesce((p -> 'run' ->> 'from')::timestamptz, now()) - interval '2 days';

  -- events: speeding (one per start) and long stops outside geofences (merged when they touch)
  for r in
    select t.id as truck_id, e ->> 'kind' as kind,
           (e ->> 'started_at')::timestamptz as started_at, (e ->> 'ended_at')::timestamptz as ended_at,
           nullif(e ->> 'max_speed', '')::numeric::int as max_speed, nullif(e ->> 'place', '') as place,
           nullif(e ->> 'lat', '')::double precision as lat, nullif(e ->> 'lon', '')::double precision as lon
      from jsonb_array_elements(coalesce(p -> 'events', '[]')) e
      join public.trucks t on t.wialon_unit_id = e ->> 'unit' and t.merged_into_id is null
     where e ->> 'kind' in ('speeding', 'long_stop')
     order by 1, 2, 3
  loop
    v_id := null;
    if r.kind = 'long_stop' then
      select x.id into v_id from public.gps_events x
       where x.truck_id = r.truck_id and x.kind = 'long_stop'
         and x.started_at <= r.ended_at + interval '5 minutes' and x.ended_at >= r.started_at - interval '5 minutes'
       order by x.started_at limit 1;
    end if;
    if v_id is null then
      insert into public.gps_events as x (truck_id, kind, started_at, ended_at, minutes, max_speed, place, lat, lon)
      values (r.truck_id, r.kind, r.started_at, greatest(r.ended_at, r.started_at),
              round(extract(epoch from greatest(r.ended_at, r.started_at) - r.started_at) / 60)::int,
              r.max_speed, r.place, r.lat, r.lon)
      on conflict (truck_id, kind, started_at) do update set
        ended_at = excluded.ended_at, minutes = excluded.minutes, max_speed = excluded.max_speed,
        place = coalesce(excluded.place, x.place), lat = coalesce(excluded.lat, x.lat), lon = coalesce(excluded.lon, x.lon)
      where (x.ended_at, x.minutes, x.max_speed) is distinct from (excluded.ended_at, excluded.minutes, excluded.max_speed);
    else
      update public.gps_events x set
        started_at = least(x.started_at, r.started_at),
        ended_at   = greatest(x.ended_at, r.ended_at),
        minutes    = round(extract(epoch from greatest(x.ended_at, r.ended_at) - least(x.started_at, r.started_at)) / 60)::int,
        place      = coalesce(x.place, r.place), lat = coalesce(x.lat, r.lat), lon = coalesce(x.lon, r.lon)
      where x.id = v_id
        and (x.started_at, x.ended_at) is distinct from (least(x.started_at, r.started_at), greatest(x.ended_at, r.ended_at));
    end if;
    n_events := n_events + 1;
  end loop;

  -- last positions (never go back in time)
  for r in
    select t.id as truck_id, (x ->> 'at')::timestamptz as at, (x ->> 'lat')::double precision as lat,
           (x ->> 'lon')::double precision as lon, nullif(x ->> 'place', '') as place,
           coalesce((x ->> 'speed')::numeric, 0)::int as speed
      from jsonb_array_elements(coalesce(p -> 'positions', '[]')) x
      join public.trucks t on t.wialon_unit_id = x ->> 'unit' and t.merged_into_id is null
     where x ->> 'at' is not null
  loop
    insert into public.gps_last_position as g (truck_id, at, lat, lon, place, speed)
    values (r.truck_id, r.at, r.lat, r.lon, r.place, r.speed)
    on conflict (truck_id) do update set
      at = excluded.at, lat = excluded.lat, lon = excluded.lon,
      place = coalesce(excluded.place, case when (g.lat, g.lon) = (excluded.lat, excluded.lon) then g.place end),
      speed = excluded.speed
    where excluded.at > g.at;
    n_pos := n_pos + 1;
  end loop;

  insert into public.gps_sync_log (mode, ok, detail)
  values (coalesce(p -> 'run' ->> 'mode', 'manual'), true,
          jsonb_build_object('from', p -> 'run' -> 'from', 'to', p -> 'run' -> 'to', 'daily', n_daily,
                             'visits', n_visits, 'events', n_events, 'positions', n_pos, 'skipped', n_skip));
  -- keep the log short
  delete from public.gps_sync_log where at < now() - interval '30 days';

  return jsonb_build_object('ok', true, 'daily', n_daily, 'visits', n_visits, 'events', n_events,
                            'positions', n_pos, 'skipped', n_skip);
end
$function$;
