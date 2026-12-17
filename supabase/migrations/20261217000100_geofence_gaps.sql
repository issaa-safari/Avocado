-- Geofence gaps (17/12/2026): where trucks stop outside known sites, to find geofences to add or enlarge.
--  * gps_geofences keeps each geofence's shape from Wialon (circle: centre + radius; polygon / line: points),
--    sent by the GPS sync. Used to say how far a gap is from the nearest geofence and to draw the map.
--  * gps_gap_ignores: places marked "ignore" on the Geofence gaps page (a driver's home, a fuel stop),
--    with who and why. Anyone who can open the page (dashboard or users permission) can add or remove one.
--  * gps_ingest: the geofence part also stores the shape. Nothing else in it changes.

-- ---------------------------------------------------------------------------
-- 1. Geofence shapes
-- ---------------------------------------------------------------------------
alter table public.gps_geofences
  add column shape    text check (shape in ('circle', 'polygon', 'line')),
  add column lat      double precision,
  add column lon      double precision,
  add column radius_m int,
  add column points   jsonb;
comment on column public.gps_geofences.lat is 'Centre (circle) or middle of the bounds (polygon, line).';
comment on column public.gps_geofences.radius_m is 'Circle radius; for a line, its width.';
comment on column public.gps_geofences.points is 'Polygon or line points as [[lat, lon], ...].';

-- ---------------------------------------------------------------------------
-- 2. Ignored gaps
-- ---------------------------------------------------------------------------
create table public.gps_gap_ignores (
  id         uuid primary key default gen_random_uuid(),
  lat        double precision not null check (lat between -90 and 90),
  lon        double precision not null check (lon between -180 and 180),
  radius_m   int not null default 300 check (radius_m between 50 and 2000),
  reason     text not null check (length(trim(reason)) between 2 and 200),
  created_by uuid references public.profiles (id) default auth.uid(),
  created_at timestamptz not null default now()
);
alter table public.gps_gap_ignores enable row level security;
create policy gps_gap_ignores_read on public.gps_gap_ignores for select to authenticated
  using ((select app.is_active_user()));
create policy gps_gap_ignores_add on public.gps_gap_ignores for insert to authenticated
  with check ((select app.has_perm('dashboard') or app.has_perm('users')) and created_by = (select auth.uid()));
create policy gps_gap_ignores_remove on public.gps_gap_ignores for delete to authenticated
  using ((select app.has_perm('dashboard') or app.has_perm('users')));
grant select, insert, delete on public.gps_gap_ignores to authenticated;
grant all on public.gps_gap_ignores to service_role;
create trigger audit after insert or update or delete on public.gps_gap_ignores
  for each row execute function app.audit();

-- ---------------------------------------------------------------------------
-- 3. GPS sync stores geofence shapes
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
  n_stops  int := 0;
  n_trips  int := 0;
  n_skip   int := 0;
begin
  -- geofences
  -- geofences, with their shape when the sync sends one (a run without shapes keeps the stored shape)
  insert into public.gps_geofences (wialon_id, name, site_type, shape, lat, lon, radius_m, points)
  select (g ->> 'id')::bigint, g ->> 'name', app.geofence_site_type(g ->> 'name'),
         nullif(g ->> 'shape', ''), nullif(g ->> 'lat', '')::double precision, nullif(g ->> 'lon', '')::double precision,
         nullif(g ->> 'radius_m', '')::numeric::int, case when jsonb_typeof(g -> 'points') = 'array' then g -> 'points' end
    from jsonb_array_elements(coalesce(p -> 'geofences', '[]')) g
  on conflict (wialon_id) do update
     set name = excluded.name,
         site_type = case when gps_geofences.type_locked then gps_geofences.site_type else excluded.site_type end,
         shape    = coalesce(excluded.shape, gps_geofences.shape),
         lat      = case when excluded.shape is null then gps_geofences.lat else excluded.lat end,
         lon      = case when excluded.shape is null then gps_geofences.lon else excluded.lon end,
         radius_m = case when excluded.shape is null then gps_geofences.radius_m else excluded.radius_m end,
         points   = case when excluded.shape is null then gps_geofences.points else excluded.points end,
         updated_at = now()
   where gps_geofences.name is distinct from excluded.name
      or (not gps_geofences.type_locked and gps_geofences.site_type is distinct from excluded.site_type)
      or (excluded.shape is not null and
          (gps_geofences.shape, gps_geofences.lat, gps_geofences.lon, gps_geofences.radius_m, gps_geofences.points)
          is distinct from (excluded.shape, excluded.lat, excluded.lon, excluded.radius_m, excluded.points));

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

  -- stops of 30 minutes or more (job start rule) and trips with their km (50 km rule)
  for r in
    select t.id as truck_id, (s ->> 'started_at')::timestamptz as started_at, (s ->> 'ended_at')::timestamptz as ended_at,
           coalesce((select array_agg(g::bigint) from jsonb_array_elements_text(coalesce(s -> 'geofence_ids', '[]')) g), '{}') as geofence_ids,
           nullif(s ->> 'place', '') as place,
           nullif(s ->> 'lat', '')::double precision as lat, nullif(s ->> 'lon', '')::double precision as lon
      from jsonb_array_elements(coalesce(p -> 'stops', '[]')) s
      join public.trucks t on t.wialon_unit_id = s ->> 'unit' and t.merged_into_id is null
  loop
    insert into public.gps_stops as x (truck_id, started_at, ended_at, minutes, geofence_ids, place, lat, lon)
    values (r.truck_id, r.started_at, greatest(r.ended_at, r.started_at),
            round(extract(epoch from greatest(r.ended_at, r.started_at) - r.started_at) / 60)::int,
            r.geofence_ids, r.place, r.lat, r.lon)
    on conflict (truck_id, started_at) do update set
      ended_at = excluded.ended_at, minutes = excluded.minutes, geofence_ids = excluded.geofence_ids,
      place = coalesce(excluded.place, x.place), lat = coalesce(excluded.lat, x.lat), lon = coalesce(excluded.lon, x.lon)
    where (x.ended_at, x.geofence_ids) is distinct from (excluded.ended_at, excluded.geofence_ids);
    n_stops := n_stops + 1;
  end loop;

  for r in
    select t.id as truck_id, (x ->> 'started_at')::timestamptz as started_at, (x ->> 'ended_at')::timestamptz as ended_at,
           round(coalesce((x ->> 'km')::numeric, 0), 1) as km
      from jsonb_array_elements(coalesce(p -> 'trips', '[]')) x
      join public.trucks t on t.wialon_unit_id = x ->> 'unit' and t.merged_into_id is null
  loop
    insert into public.gps_trips as g (truck_id, started_at, ended_at, km)
    values (r.truck_id, r.started_at, greatest(r.ended_at, r.started_at), r.km)
    on conflict (truck_id, started_at) do update set ended_at = excluded.ended_at, km = excluded.km
    where (g.ended_at, g.km) is distinct from (excluded.ended_at, excluded.km);
    n_trips := n_trips + 1;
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
                             'visits', n_visits, 'events', n_events, 'positions', n_pos, 'stops', n_stops, 'trips', n_trips, 'skipped', n_skip));
  -- keep the log short
  delete from public.gps_sync_log where at < now() - interval '30 days';

  return jsonb_build_object('ok', true, 'daily', n_daily, 'visits', n_visits, 'events', n_events,
                            'positions', n_pos, 'stops', n_stops, 'trips', n_trips, 'skipped', n_skip);
end
$function$;

