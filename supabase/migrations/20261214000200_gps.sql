-- GPS from Wialon (Phase 2): daily km per truck, site visits, speeding and long stops,
-- last positions, and waiting time at customers (free hours per client).
-- Rows are written only by the gps-sync Edge Function (service role) through public.gps_ingest.
-- Everyone signed in may read them; only Master data may link geofences to clients.

-- ---------------------------------------------------------------------------
-- Waiting time: free hours at the customer before waiting time counts.
-- ---------------------------------------------------------------------------
alter table public.clients add column free_hours numeric(5,2) not null default 3
  check (free_hours >= 0 and free_hours <= 240);

-- ---------------------------------------------------------------------------
-- Site type from the geofence name (the names follow the Wialon convention).
-- ---------------------------------------------------------------------------
create or replace function app.geofence_site_type(p_name text) returns text
language sql immutable set search_path = ''
as $$
  select case
    when p_name ~* '^\s*(cust|cyst)\M' or p_name ~* '\mroofings\M' or p_name ~* '\mepza\M' then 'customer'
    when p_name ~* '^\s*icd\M' then 'loading'
    when p_name ~* '^\s*border' then 'border'
    when p_name ~* '(yard|cfs|dry port|^\s*port\M|terminal|habour|harbour|^\s*rail\M)' then 'yard'
    else 'other'
  end
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table public.gps_geofences (
  id          uuid primary key default gen_random_uuid(),
  wialon_id   bigint not null unique,
  name        text not null,
  site_type   text not null check (site_type in ('customer', 'loading', 'yard', 'border', 'other')),
  updated_at  timestamptz not null default now()
);

create table public.client_geofences (
  id                 uuid primary key default gen_random_uuid(),
  client_id          uuid not null references public.clients (id) on delete cascade,
  wialon_geofence_id bigint not null unique,
  created_by         uuid default auth.uid(),
  created_at         timestamptz not null default now()
);
create index client_geofences_client_idx on public.client_geofences (client_id);

create table public.gps_daily (
  id             uuid primary key default gen_random_uuid(),
  truck_id       uuid not null references public.trucks (id) on delete cascade,
  date           date not null,
  km             numeric(8,1) not null default 0,
  driving_hours  numeric(5,2) not null default 0,
  engine_hours   numeric(5,2) not null default 0,
  idle_hours     numeric(5,2) not null default 0,
  max_speed      integer not null default 0,
  first_move     timestamptz,
  last_move      timestamptz,
  night_km       numeric(8,1) not null default 0,     -- 00:00-05:00 and 20:00-24:00 that day
  unique (truck_id, date)
);
create index gps_daily_date_idx on public.gps_daily (date);

create table public.site_visits (
  id            uuid primary key default gen_random_uuid(),
  truck_id      uuid not null references public.trucks (id) on delete cascade,
  geofence_id   bigint not null,
  geofence_name text not null,
  site_type     text not null check (site_type in ('customer', 'loading', 'yard', 'border')),
  arrived_at    timestamptz not null,
  left_at       timestamptz not null,
  hours         numeric(7,2) not null,
  ongoing       boolean not null default false,       -- still inside at the last sync
  unique (truck_id, geofence_id, arrived_at),
  check (left_at >= arrived_at)
);
create index site_visits_arrived_idx on public.site_visits (arrived_at);
create index site_visits_geofence_idx on public.site_visits (geofence_id, arrived_at);

create table public.gps_events (
  id          uuid primary key default gen_random_uuid(),
  truck_id    uuid not null references public.trucks (id) on delete cascade,
  kind        text not null check (kind in ('speeding', 'long_stop')),
  started_at  timestamptz not null,
  ended_at    timestamptz not null,
  minutes     integer not null,
  max_speed   integer,
  place       text,
  lat         double precision,
  lon         double precision,
  unique (truck_id, kind, started_at)
);
create index gps_events_started_idx on public.gps_events (started_at);

create table public.gps_last_position (
  id        uuid primary key default gen_random_uuid(),
  truck_id  uuid not null unique references public.trucks (id) on delete cascade,
  at        timestamptz not null,
  lat       double precision not null,
  lon       double precision not null,
  place     text,
  speed     integer not null default 0
);

create table public.gps_sync_log (
  id      uuid primary key default gen_random_uuid(),
  at      timestamptz not null default now(),
  mode    text not null,
  ok      boolean not null,
  detail  jsonb not null default '{}'
);
create index gps_sync_log_at_idx on public.gps_sync_log (at desc);

-- ---------------------------------------------------------------------------
-- RLS + audit, like every other table
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['gps_geofences', 'client_geofences', 'gps_daily', 'site_visits', 'gps_events',
                           'gps_last_position', 'gps_sync_log']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using ((select app.is_active_user()))',
                   t || '_read', t);
    execute format('create trigger audit after insert or update or delete on public.%I
                    for each row execute function app.audit()', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end
$$;

create policy client_geofences_admin on public.client_geofences for all to authenticated
  using ((select app.has_perm('master_data'))) with check ((select app.has_perm('master_data')));
grant insert, update, delete on public.client_geofences to authenticated;

-- ---------------------------------------------------------------------------
-- Visits at customers with the client's free time (security invoker: RLS of the reader applies)
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- Ingest (service role only). p: {run:{mode,from,to}, geofences:[{id,name}],
--   daily:[{unit,date,km,driving_hours,engine_hours,idle_hours,max_speed,first_move,last_move,night_km}],
--   visits:[{unit,geofence_id,geofence_name,arrived_at,left_at,ongoing}],
--   events:[{unit,kind,started_at,ended_at,max_speed,place,lat,lon}],
--   positions:[{unit,at,lat,lon,place,speed}]}
-- Visits and long stops that touch (gap up to 10 / 5 minutes) are merged into one, so a stay
-- split at midnight or by a short GPS gap counts once.
-- ---------------------------------------------------------------------------
create or replace function public.gps_ingest(p jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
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
  on conflict (wialon_id) do update set name = excluded.name, site_type = excluded.site_type, updated_at = now()
   where (gps_geofences.name, gps_geofences.site_type) is distinct from (excluded.name, excluded.site_type);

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
    v_type := app.geofence_site_type(r.geofence_name);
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
$$;

-- a failed run is logged too
create or replace function public.gps_log_failure(p_mode text, p_error text) returns void
language sql security definer set search_path = ''
as $$
  insert into public.gps_sync_log (mode, ok, detail) values (p_mode, false, jsonb_build_object('error', left(p_error, 500)))
$$;

revoke all on function public.gps_ingest(jsonb) from public, anon, authenticated;
revoke all on function public.gps_log_failure(text, text) from public, anon, authenticated;
grant execute on function public.gps_ingest(jsonb) to service_role;
grant execute on function public.gps_log_failure(text, text) to service_role;
grant execute on function app.geofence_site_type(text) to authenticated, service_role;
