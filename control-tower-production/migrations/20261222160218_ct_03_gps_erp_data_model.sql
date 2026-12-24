-- 20261214144728 gps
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

-- 20261216141745 site_types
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
-- 20261216171202 geofence_duplicates
alter table app.site_type_undo add column old_row jsonb;
alter table app.site_type_undo drop constraint site_type_undo_kind_check;
alter table app.site_type_undo add constraint site_type_undo_kind_check
  check (kind in ('geofence', 'visit', 'removed_visit'));

create temporary table dup_change (wialon_id bigint primary key, name text not null) on commit drop;
insert into dup_change values (36, 'Cyst EPZA'), (44, 'malaba border'), (45, 'NICD');

insert into app.site_type_undo (batch, kind, row_id, wialon_id, old_type, old_locked, new_type)
select '2026-12-16 duplicates', 'geofence', g.id, g.wialon_id, g.site_type, g.type_locked, 'other'
  from public.gps_geofences g join dup_change c on c.wialon_id = g.wialon_id and g.name = c.name;

insert into app.site_type_undo (batch, kind, row_id, wialon_id, old_type, new_type, old_row)
select '2026-12-16 duplicates', 'removed_visit', v.id, v.geofence_id, v.site_type, 'other', to_jsonb(v)
  from public.site_visits v
  join public.gps_geofences g on g.wialon_id = v.geofence_id
  join dup_change c on c.wialon_id = g.wialon_id and g.name = c.name;

delete from public.site_visits v
 using public.gps_geofences g, dup_change c
 where g.wialon_id = v.geofence_id and c.wialon_id = g.wialon_id and g.name = c.name;

update public.gps_geofences g
   set site_type = 'other', type_locked = true, updated_at = now()
  from dup_change c
 where c.wialon_id = g.wialon_id and g.name = c.name;
-- 20261216171404 job_control
-- Job control (16/12/2026). Approved 16/12/2026.
--
--  1. Permission job_control: all job-control flags and lists, and the Ethos copies. Not in the
--     Admin preset. Only someone who has it can give it or take it away (checked in the database).
--     Given to Issa (owner@example.invalid) only.
--  2. Read-only copies of Ethos (ERPNext): Sales Orders (= Job Files) with items (incl. Ethos's own
--     delivered quantity), Delivery Notes and Delivery Trips. Written only by the ethos-sync Edge Function (service role), read
--     only with job_control. No rates, amounts or totals. Not in the audit log.
--  3. allocation_trucks.job_file: each allocated truck has a Job File (Sales Order number) or none
--     yet ("No job file yet"). Set through set_job_file(), logged in allocation_changes.
--     Dispatchers search open files through job_file_search() (number, customer, consignee, BL only).
--  4. GPS: stops of 30 minutes or more (gps_stops) and trips with km (gps_trips), for the
--     "job started" rule. The 2-hour long-stop report (gps_events) is unchanged.
--  5. ethos-sync schedule (pg_cron), protected like gps-sync.

create or replace function app.all_permissions() returns text[]
language sql immutable set search_path = ''
as $$
  select array['allocation.view', 'allocation.edit', 'shift.enter', 'shift.close', 'shift.reopen', 'reports',
               'dashboard', 'history', 'master_data', 'users', 'any_date', 'job_control']
$$;

create or replace function app.role_preset(p_role public.app_role) returns text[]
language sql immutable set search_path = ''
as $$
  select case p_role
    when 'admin' then array_remove(app.all_permissions(), 'job_control')   -- never in a preset
    when 'manager' then array['allocation.view', 'reports', 'dashboard', 'history']
    when 'dispatcher' then array['allocation.view', 'allocation.edit', 'shift.enter', 'shift.close', 'shift.reopen', 'reports']
    when 'clerk' then array['shift.enter', 'shift.close', 'reports']
    else '{}'::text[] end
$$;

create or replace function app.job_control_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  had boolean := tg_op = 'UPDATE' and 'job_control' = any (coalesce(old.permissions, '{}'));
  has boolean := 'job_control' = any (coalesce(new.permissions, '{}'));
begin
  if had is distinct from has and auth.uid() is not null and not app.has_perm('job_control') then
    raise exception 'Only someone with Job control can give or take away Job control.' using errcode = '42501';
  end if;
  return new;
end
$$;
create trigger zz_job_control_guard before insert or update of permissions on public.profiles
  for each row execute function app.job_control_guard();

update public.profiles p
   set permissions = array_append(p.permissions, 'job_control')
 where lower(p.email) = 'owner@example.invalid' and not 'job_control' = any (p.permissions);

create table public.ethos_sales_orders (
  name                 text primary key,
  docstatus            int not null,
  status               text,
  customer             text,
  customer_name        text,
  consignee            text,
  job_location         text,
  destination_type     text,
  order_type           text,
  bl_number            text,
  description          text,
  vessel_arrival_date  date,
  expected_start       date,
  expected_end         date,
  delivery_date        date,
  delivery_status      text,
  per_delivered        numeric(6, 2),
  billing_status       text,
  per_billed           numeric(6, 2),
  created_at           timestamptz,
  modified_at          timestamptz,
  synced_at            timestamptz not null default now()
);
create index ethos_sales_orders_status_idx on public.ethos_sales_orders (status);

create table public.ethos_so_items (
  so_name         text not null references public.ethos_sales_orders (name) on delete cascade,
  idx             int not null,
  item_code       text,
  item_name       text,
  qty             numeric(14, 3),
  uom             text,
  delivered_qty   numeric(14, 3),
  returned_qty    numeric(14, 3),
  container_no    text,
  bags            int,
  route           text,
  primary key (so_name, idx)
);

create table public.ethos_delivery_notes (
  name            text primary key,
  docstatus       int not null,
  status          text,
  so_name         text,
  plate           text,
  truck_id        uuid references public.trucks (id),
  trailer         text,
  driver          text,
  driver_name     text,
  customer        text,
  customer_name   text,
  consignee       text,
  posting_date    date,
  posting_time    time,
  slip_refs       text,
  slips           text[] not null default '{}',
  bl_number       text,
  is_return       boolean not null default false,
  per_billed      numeric(6, 2),
  created_at      timestamptz,
  modified_at     timestamptz,
  synced_at       timestamptz not null default now()
);
create index ethos_delivery_notes_so_idx on public.ethos_delivery_notes (so_name);
create index ethos_delivery_notes_truck_idx on public.ethos_delivery_notes (truck_id, posting_date);
create index ethos_delivery_notes_slips_idx on public.ethos_delivery_notes using gin (slips);

create table public.ethos_delivery_trips (
  name            text primary key,
  docstatus       int not null,
  status          text,
  so_name         text,
  dn_name         text,
  plate           text,
  truck_id        uuid references public.trucks (id),
  trailer         text,
  driver          text,
  driver_name     text,
  departure_time  timestamptz,
  slip_ref        text,
  slips           text[] not null default '{}',
  bl_number       text,
  created_at      timestamptz,
  modified_at     timestamptz,
  synced_at       timestamptz not null default now()
);
create index ethos_delivery_trips_so_idx on public.ethos_delivery_trips (so_name);
create index ethos_delivery_trips_truck_idx on public.ethos_delivery_trips (truck_id, departure_time);

create table public.ethos_sync_log (
  id      uuid primary key default gen_random_uuid(),
  at      timestamptz not null default now(),
  mode    text not null,
  ok      boolean not null,
  detail  jsonb not null default '{}'
);
create index ethos_sync_log_at_idx on public.ethos_sync_log (at desc);

create table public.ethos_sync_state (
  doctype        text primary key,
  last_modified  text,
  updated_at     timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['ethos_sales_orders', 'ethos_so_items', 'ethos_delivery_notes',
                           'ethos_delivery_trips', 'ethos_sync_log', 'ethos_sync_state']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using ((select app.has_perm(''job_control'')))',
                   t || '_read', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end
$$;

create or replace function app.slip_numbers(p text) returns text[]
language sql immutable parallel safe set search_path = ''
as $$
  select coalesce(array_agg(distinct ltrim(m[1], '0')) filter (where ltrim(m[1], '0') <> ''), '{}')
    from regexp_matches(coalesce(p, ''), '(\d{3,7})', 'g') m
$$;

create or replace function public.ethos_ingest(p jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  n_so int := 0; n_dn int := 0; n_dt int := 0;
  o jsonb; d jsonb; s jsonb;
begin
  for o in select * from jsonb_array_elements(coalesce(p -> 'orders', '[]')) loop
    insert into public.ethos_sales_orders as x (name, docstatus, status, customer, customer_name, consignee, job_location,
      destination_type, order_type, bl_number, description, vessel_arrival_date, expected_start, expected_end,
      delivery_date, delivery_status, per_delivered, billing_status, per_billed, created_at, modified_at, synced_at)
    values (o ->> 'name', (o ->> 'docstatus')::int, o ->> 'status', o ->> 'customer', o ->> 'customer_name',
      o ->> 'consignee', o ->> 'job_location', o ->> 'destination_type', o ->> 'order_type', o ->> 'bl_number',
      o ->> 'description', nullif(o ->> 'vessel_arrival_date', '')::date, nullif(o ->> 'expected_start', '')::date,
      nullif(o ->> 'expected_end', '')::date, nullif(o ->> 'delivery_date', '')::date, o ->> 'delivery_status',
      nullif(o ->> 'per_delivered', '')::numeric, o ->> 'billing_status', nullif(o ->> 'per_billed', '')::numeric,
      nullif(o ->> 'created_at', '')::timestamptz, nullif(o ->> 'modified_at', '')::timestamptz, now())
    on conflict (name) do update set docstatus = excluded.docstatus, status = excluded.status,
      customer = excluded.customer, customer_name = excluded.customer_name, consignee = excluded.consignee,
      job_location = excluded.job_location, destination_type = excluded.destination_type,
      order_type = excluded.order_type, bl_number = excluded.bl_number, description = excluded.description,
      vessel_arrival_date = excluded.vessel_arrival_date, expected_start = excluded.expected_start,
      expected_end = excluded.expected_end, delivery_date = excluded.delivery_date,
      delivery_status = excluded.delivery_status, per_delivered = excluded.per_delivered,
      billing_status = excluded.billing_status, per_billed = excluded.per_billed,
      created_at = excluded.created_at, modified_at = excluded.modified_at, synced_at = now();
    if o ? 'items' then
      delete from public.ethos_so_items i where i.so_name = o ->> 'name';
      insert into public.ethos_so_items (so_name, idx, item_code, item_name, qty, uom, delivered_qty, returned_qty,
                                         container_no, bags, route)
      select o ->> 'name', (i ->> 'idx')::int, i ->> 'item_code', i ->> 'item_name', nullif(i ->> 'qty', '')::numeric,
             i ->> 'uom', nullif(i ->> 'delivered_qty', '')::numeric, nullif(i ->> 'returned_qty', '')::numeric,
             i ->> 'container_no', nullif(i ->> 'bags', '')::int, i ->> 'route'
        from jsonb_array_elements(o -> 'items') i
      on conflict do nothing;
    end if;
    n_so := n_so + 1;
  end loop;

  for d in select * from jsonb_array_elements(coalesce(p -> 'notes', '[]')) loop
    insert into public.ethos_delivery_notes as x (name, docstatus, status, so_name, plate, truck_id, trailer, driver,
      driver_name, customer, customer_name, consignee, posting_date, posting_time, slip_refs, slips, bl_number,
      is_return, per_billed, created_at, modified_at, synced_at)
    values (d ->> 'name', (d ->> 'docstatus')::int, d ->> 'status', nullif(d ->> 'so_name', ''),
      app.normalize_plate(d ->> 'plate'),
      (select t.id from public.trucks t where t.plate = app.normalize_plate(d ->> 'plate') and t.merged_into_id is null),
      d ->> 'trailer', d ->> 'driver', d ->> 'driver_name', d ->> 'customer', d ->> 'customer_name', d ->> 'consignee',
      nullif(d ->> 'posting_date', '')::date, nullif(d ->> 'posting_time', '')::time, d ->> 'slip_refs',
      app.slip_numbers(d ->> 'slip_refs'), d ->> 'bl_number', coalesce((d ->> 'is_return')::boolean, false),
      nullif(d ->> 'per_billed', '')::numeric, nullif(d ->> 'created_at', '')::timestamptz,
      nullif(d ->> 'modified_at', '')::timestamptz, now())
    on conflict (name) do update set docstatus = excluded.docstatus, status = excluded.status,
      so_name = excluded.so_name, plate = excluded.plate, truck_id = excluded.truck_id, trailer = excluded.trailer,
      driver = excluded.driver, driver_name = excluded.driver_name, customer = excluded.customer,
      customer_name = excluded.customer_name, consignee = excluded.consignee, posting_date = excluded.posting_date,
      posting_time = excluded.posting_time, slip_refs = excluded.slip_refs, slips = excluded.slips,
      bl_number = excluded.bl_number, is_return = excluded.is_return, per_billed = excluded.per_billed,
      created_at = excluded.created_at, modified_at = excluded.modified_at, synced_at = now();
    n_dn := n_dn + 1;
  end loop;

  for s in select * from jsonb_array_elements(coalesce(p -> 'trips', '[]')) loop
    insert into public.ethos_delivery_trips as x (name, docstatus, status, so_name, dn_name, plate, truck_id, trailer,
      driver, driver_name, departure_time, slip_ref, slips, bl_number, created_at, modified_at, synced_at)
    values (s ->> 'name', (s ->> 'docstatus')::int, s ->> 'status', nullif(s ->> 'so_name', ''), nullif(s ->> 'dn_name', ''),
      app.normalize_plate(s ->> 'plate'),
      (select t.id from public.trucks t where t.plate = app.normalize_plate(s ->> 'plate') and t.merged_into_id is null),
      s ->> 'trailer', s ->> 'driver', s ->> 'driver_name', nullif(s ->> 'departure_time', '')::timestamptz,
      s ->> 'slip_ref', app.slip_numbers(s ->> 'slip_ref'), s ->> 'bl_number',
      nullif(s ->> 'created_at', '')::timestamptz, nullif(s ->> 'modified_at', '')::timestamptz, now())
    on conflict (name) do update set docstatus = excluded.docstatus, status = excluded.status,
      so_name = excluded.so_name, dn_name = excluded.dn_name, plate = excluded.plate, truck_id = excluded.truck_id,
      trailer = excluded.trailer, driver = excluded.driver, driver_name = excluded.driver_name,
      departure_time = excluded.departure_time, slip_ref = excluded.slip_ref, slips = excluded.slips,
      bl_number = excluded.bl_number, created_at = excluded.created_at, modified_at = excluded.modified_at,
      synced_at = now();
    n_dt := n_dt + 1;
  end loop;

  insert into public.ethos_sync_state (doctype, last_modified, updated_at)
  select k, v #>> '{}', now() from jsonb_each(coalesce(p -> 'state', '{}')) as e(k, v)
  on conflict (doctype) do update set last_modified = excluded.last_modified, updated_at = now();

  insert into public.ethos_sync_log (mode, ok, detail)
  values (coalesce(p -> 'run' ->> 'mode', 'manual'), true,
          jsonb_build_object('orders', n_so, 'notes', n_dn, 'trips', n_dt) || coalesce(p -> 'run' -> 'detail', '{}'));
  delete from public.ethos_sync_log where at < now() - interval '30 days';
  return jsonb_build_object('ok', true, 'orders', n_so, 'notes', n_dn, 'trips', n_dt);
end
$$;
revoke all on function public.ethos_ingest(jsonb) from public, anon, authenticated;
grant execute on function public.ethos_ingest(jsonb) to service_role;

create or replace function public.ethos_log_failure(p_mode text, p_error text) returns void
language sql security definer set search_path = ''
as $$ insert into public.ethos_sync_log (mode, ok, detail) values (p_mode, false, jsonb_build_object('error', left(p_error, 500))) $$;
revoke all on function public.ethos_log_failure(text, text) from public, anon, authenticated;
grant execute on function public.ethos_log_failure(text, text) to service_role;

create or replace function app.ethos_link_truck() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.ethos_delivery_notes n set truck_id = new.id where n.plate = new.plate and n.truck_id is null;
  update public.ethos_delivery_trips n set truck_id = new.id where n.plate = new.plate and n.truck_id is null;
  return new;
end
$$;
create trigger ethos_link_truck after insert or update of plate on public.trucks
  for each row execute function app.ethos_link_truck();

alter table public.allocation_trucks add column job_file text
  check (job_file ~ '^[A-Z]{2,5}-[A-Z]{2,5}-\d{4}-\d{3,6}$');
create index allocation_trucks_job_file_idx on public.allocation_trucks (job_file) where job_file is not null;

alter table public.allocation_changes drop constraint allocation_changes_kind_check;
alter table public.allocation_changes add constraint allocation_changes_kind_check
  check (kind in ('job_added', 'job_cancelled', 'status_changed', 'truck_added', 'truck_removed', 'truck_replaced',
                  'truck_moved', 'driver_changed', 'trailer_changed', 'job_file_changed'));

create or replace function app.allocation_inherit_job_file() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.replaced_by_row is not null and new.job_file is not null then
    update public.allocation_trucks a set job_file = new.job_file
     where a.id = new.replaced_by_row and a.job_file is null and a.job_id = new.job_id;
  end if;
  return new;
end
$$;
create trigger allocation_inherit_job_file after update of replaced_by_row on public.allocation_trucks
  for each row execute function app.allocation_inherit_job_file();

create or replace function public.job_file_search(p_q text) returns table (
  name text, customer_name text, consignee text, bl_number text, job_location text, created date
)
language plpgsql stable security definer set search_path = ''
as $$
declare q text := '%' || lower(trim(coalesce(p_q, ''))) || '%';
begin
  if not (app.has_perm('allocation.edit') or app.has_perm('job_control')) then
    raise exception 'You can''t choose Job Files.' using errcode = '42501';
  end if;
  return query
  select o.name, o.customer_name, o.consignee, o.bl_number, o.job_location, (o.created_at at time zone 'Africa/Nairobi')::date
    from public.ethos_sales_orders o
   where o.docstatus = 1 and coalesce(o.status, '') not in ('Completed', 'Closed', 'Cancelled')
     and (lower(o.name) like q or lower(coalesce(o.customer_name, '')) like q or lower(coalesce(o.consignee, '')) like q
          or lower(coalesce(o.bl_number, '')) like q or lower(coalesce(o.job_location, '')) like q)
   order by o.created_at desc nulls last
   limit 25;
end
$$;
revoke all on function public.job_file_search(text) from public, anon;
grant execute on function public.job_file_search(text) to authenticated;

create or replace function public.set_job_file(p_line uuid, p_job_file text, p_whole_job boolean default false)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  a public.allocation_trucks;
  v_file text := nullif(upper(trim(coalesce(p_job_file, ''))), '');
  r record;
  n int := 0;
begin
  select * into a from public.allocation_trucks t where t.id = p_line and t.status = 'active';
  if a.id is null then
    return jsonb_build_object('ok', false, 'error', 'This truck is no longer on the job. Reload the page.');
  end if;
  if not (app.can_write_allocations(a.base_id, a.date) or app.has_perm('job_control')) then
    return jsonb_build_object('ok', false, 'error', 'You can''t change allocations for this base on this date.');
  end if;
  if v_file is not null and not exists (select 1 from public.ethos_sales_orders o where o.name = v_file and o.docstatus = 1) then
    return jsonb_build_object('ok', false, 'error', 'Job File ' || v_file || ' was not found in Ethos.');
  end if;
  for r in
    select t.id, t.job_file, k.plate from public.allocation_trucks t join public.trucks k on k.id = t.truck_id
     where t.status = 'active' and (t.id = p_line or (p_whole_job and t.job_id = a.job_id))
       and t.job_file is distinct from v_file
  loop
    update public.allocation_trucks t set job_file = v_file, updated_at = now() where t.id = r.id;
    insert into public.allocation_changes (date, base_id, job_id, allocation_truck_id, kind, detail)
    values (a.date, a.base_id, a.job_id, r.id, 'job_file_changed',
            r.plate || ': Job File ' || coalesce(r.job_file, 'none') || ' → ' || coalesce(v_file, 'none'));
    n := n + 1;
  end loop;
  return jsonb_build_object('ok', true, 'changed', n);
end
$$;
revoke all on function public.set_job_file(uuid, text, boolean) from public, anon;
grant execute on function public.set_job_file(uuid, text, boolean) to authenticated;

create table public.gps_stops (
  id           uuid primary key default gen_random_uuid(),
  truck_id     uuid not null references public.trucks (id),
  started_at   timestamptz not null,
  ended_at     timestamptz not null,
  minutes      int not null,
  geofence_ids bigint[] not null default '{}',
  place        text,
  lat          double precision,
  lon          double precision,
  unique (truck_id, started_at)
);
create index gps_stops_truck_idx on public.gps_stops (truck_id, started_at);

create table public.gps_trips (
  truck_id    uuid not null references public.trucks (id),
  started_at  timestamptz not null,
  ended_at    timestamptz not null,
  km          numeric(8, 1) not null default 0,
  primary key (truck_id, started_at)
);

do $$
declare t text;
begin
  foreach t in array array['gps_stops', 'gps_trips']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using ((select app.is_active_user()))',
                   t || '_read', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end
$$;

create or replace function public.gps_km_reached(p_items jsonb, p_km numeric)
returns table (truck_id uuid, after timestamptz, reached_at timestamptz)
language sql stable security invoker set search_path = ''
as $$
  select i.truck_id, i.after,
         (select x.ended_at from (
            select t.ended_at, sum(t.km) over (order by t.started_at) as cum
              from public.gps_trips t
             where t.truck_id = i.truck_id and t.started_at >= i.after and t.started_at < i.after + interval '7 days'
          ) x where x.cum >= p_km order by x.ended_at limit 1)
    from jsonb_to_recordset(p_items) as i(truck_id uuid, after timestamptz)
$$;
grant execute on function public.gps_km_reached(jsonb, numeric) to authenticated;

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
  insert into public.gps_geofences (wialon_id, name, site_type)
  select (g ->> 'id')::bigint, g ->> 'name', app.geofence_site_type(g ->> 'name')
    from jsonb_array_elements(coalesce(p -> 'geofences', '[]')) g
  on conflict (wialon_id) do update
     set name = excluded.name,
         site_type = case when gps_geofences.type_locked then gps_geofences.site_type else excluded.site_type end,
         updated_at = now()
   where gps_geofences.name is distinct from excluded.name
      or (not gps_geofences.type_locked and gps_geofences.site_type is distinct from excluded.site_type);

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

  for r in
    select t.id as truck_id, (v ->> 'geofence_id')::bigint as geofence_id, v ->> 'geofence_name' as geofence_name,
           (v ->> 'arrived_at')::timestamptz as arrived_at, (v ->> 'left_at')::timestamptz as left_at,
           coalesce((v ->> 'ongoing')::boolean, false) as ongoing
      from jsonb_array_elements(coalesce(p -> 'visits', '[]')) v
      join public.trucks t on t.wialon_unit_id = v ->> 'unit' and t.merged_into_id is null
     order by 1, 2, 4
  loop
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
  delete from public.site_visits s
   where s.hours < 0.25 and not s.ongoing
     and s.left_at < coalesce((p -> 'run' ->> 'to')::timestamptz, now()) - interval '1 hour'
     and s.arrived_at >= coalesce((p -> 'run' ->> 'from')::timestamptz, now()) - interval '2 days';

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
  delete from public.gps_sync_log where at < now() - interval '30 days';

  return jsonb_build_object('ok', true, 'daily', n_daily, 'visits', n_visits, 'events', n_events,
                            'positions', n_pos, 'stops', n_stops, 'trips', n_trips, 'skipped', n_skip);
end
$function$;


-- 20261217140957 geofence_gaps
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
-- 20261217195742 moving_unallocated
-- Dashboard: "Moving, not allocated" = a truck with no allocation that drove over 20 km that day by GPS (same rule as Control) (gps_daily),
-- and is not on the road. It replaces "Idle" for those trucks (a truck that moved isn't idle).
-- Trucks on the road keep the "On the road" flag only.
-- No change to the columns returned, so the screens keep working.

-- fleet_status: copied from 20261210000600_truck_status.sql, plus the gps_daily km.
create or replace function public.fleet_status(p_date date, p_base text default null)
returns table (
  truck_id uuid, plate text, truck_base_id text, alloc_base_id text, ownership text,
  job_id uuid, job_type text, is_shunting boolean, client text, vessel text,
  from_place text, to_place text, status text, driver text, trailer text,
  trips int, units numeric, unit_type text, report_lines int, shifts text[],
  last_active date, idle_days int, flags text[]
)
language plpgsql stable security invoker set search_path = ''
as $$
#variable_conflict use_column
begin
  perform app.require_read_all();
  return query
  with alloc as (
    -- a truck on several shift allocations that day: its latest one
    select distinct on (a.truck_id) a.truck_id, a.base_id, a.job_id, a.driver_id, a.trailer_id, a.truck_status_id
    from public.allocation_trucks a
    join public.allocation_jobs j on j.id = a.job_id
    left join public.statuses s on s.id = j.status_id
    where a.date = p_date and a.status = 'active' and coalesce(s.name, '') <> 'Cancelled'
    order by a.truck_id, app.slot_rank(a.slot) desc
  ),
  trip as (
    select t.truck_id, sum(t.trips)::int trips, sum(t.units) units, max(t.unit_type) unit_type,
           count(*)::int lines, array_agg(distinct t.shift order by t.shift) shifts
    from public.trip_lines t where t.date = p_date group by t.truck_id
  ),
  road as (
    -- on the road that day: left on or before it and hadn't arrived by the end of it
    select distinct t.truck_id from public.trip_lines t
    where t.started_date <= p_date and (t.on_road or t.date > p_date)
  ),
  last_alloc as (
    select a.truck_id, max(a.date) d from public.allocation_trucks a
    join public.allocation_jobs j on j.id = a.job_id
    left join public.statuses s on s.id = j.status_id
    where a.date <= p_date and a.status = 'active' and coalesce(s.name, '') <> 'Cancelled'
    group by a.truck_id
  ),
  last_trip as (
    select t.truck_id, max(t.date) d from public.trip_lines t
    where t.date <= p_date and t.trips > 0 group by t.truck_id
  ),
  km as (
    select g.truck_id, g.km from public.gps_daily g where g.date = p_date
  ),
  rows as (
    select k.id, k.plate, k.base_id kbase, k.ownership,
           al.base_id abase, al.job_id, jt.name jt, coalesce(jt.is_shunting, false) shunting,
           c.name client, j.vessel, fp.name fp, tp.name tp, st.name st,
           d.full_name driver, r.plate trailer,
           coalesce(tr.trips, 0) trips, tr.units, tr.unit_type, coalesce(tr.lines, 0) lines, tr.shifts,
           greatest(la.d, lt.d) last_active, (rd.truck_id is not null) on_road,
           coalesce(gk.km, 0) > 20 moved  -- same as Control (UNALLOCATED_MAX_KM in src/lib/gps.ts)
    from public.trucks k
    left join alloc al on al.truck_id = k.id
    left join public.allocation_jobs j on j.id = al.job_id
    left join public.job_types jt on jt.id = j.job_type_id
    left join public.clients c on c.id = j.client_id
    left join public.places fp on fp.id = j.from_place_id
    left join public.places tp on tp.id = j.to_place_id
    left join public.statuses st on st.id = coalesce(al.truck_status_id, j.status_id)
    left join public.drivers d on d.id = al.driver_id
    left join public.trailers r on r.id = al.trailer_id
    left join trip tr on tr.truck_id = k.id
    left join last_alloc la on la.truck_id = k.id
    left join last_trip lt on lt.truck_id = k.id
    left join road rd on rd.truck_id = k.id
    left join km gk on gk.truck_id = k.id
    where k.merged_into_id is null
      and (k.active or al.truck_id is not null or tr.truck_id is not null)
      and (p_base is null or k.base_id = p_base or al.base_id = p_base)
  )
  select x.id, x.plate, x.kbase, x.abase, x.ownership,
         x.job_id, x.jt, x.shunting, x.client, x.vessel, x.fp, x.tp, x.st, x.driver, x.trailer,
         x.trips, x.units, x.unit_type, x.lines, coalesce(x.shifts, '{}'),
         x.last_active,
         case when x.job_id is not null or x.trips > 0 or x.on_road or x.moved then 0 else (p_date - x.last_active)::int end,
         array_remove(array[
           case when x.on_road then 'on_road' end,
           case when x.job_id is not null and x.shunting and x.lines = 0 and not x.on_road then 'no_shift_report' end,
           case when x.job_id is not null and x.lines > 0 and x.trips = 0 and not x.on_road then 'allocated_zero_trips' end,
           case when x.job_id is null and x.trips > 0 then 'trips_not_allocated' end,
           case when x.job_id is null and not x.on_road and x.moved then 'moving_unallocated' end,
           case when x.job_id is null and x.trips = 0 and not x.on_road and not x.moved
                 and (x.last_active is null or p_date - x.last_active >= 2) then 'idle' end
         ], null)
  from rows x
  order by x.plate;
end
$$;

-- dashboard_trends: copied from 20261206001000_allocation_changes.sql. "Idle" leaves out trucks that drove over 20 km.
create or replace function public.dashboard_trends(p_from date, p_to date, p_base text default null)
returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  v jsonb;
begin
  perform app.require_read_all();
  if p_to < p_from or p_to - p_from > 92 then
    raise exception 'Choose up to 3 months.' using errcode = '22023';
  end if;
  with days as (select generate_series(p_from, p_to, interval '1 day')::date d),
  fleet as (
    select k.id from public.trucks k
    where k.active and k.merged_into_id is null and (p_base is null or k.base_id = p_base)
  ),
  alloc as (
    select a.date, a.truck_id, a.status, a.change_reason from public.allocation_trucks a
    where a.date between p_from and p_to and (p_base is null or a.base_id = p_base)
  ),
  trip as (
    select t.date, t.truck_id, t.trips, t.allocation_truck_id from public.trip_lines t
    where t.date between p_from and p_to and (p_base is null or t.base_id = p_base)
  ),
  per_day as (
    select d.d,
           coalesce((select sum(t.trips) from trip t where t.date = d.d), 0)::int trips,
           (select count(distinct a.truck_id) from alloc a where a.date = d.d and a.status = 'active')::int allocated,
           (select count(distinct t.truck_id) from trip t where t.date = d.d and t.trips > 0)::int working,
           (select count(*) from alloc a where a.date = d.d and a.status = 'replaced'
             and a.change_reason is distinct from 'wrong_entry')::int replaced,
           (select count(*) from fleet f
             where not exists (select 1 from alloc a where a.truck_id = f.id and a.date = d.d and a.status = 'active')
               and not exists (select 1 from trip t where t.truck_id = f.id and t.date = d.d and t.trips > 0)
               and not exists (select 1 from public.gps_daily g where g.truck_id = f.id and g.date = d.d and g.km > 20))::int idle
    from days d
  ),
  per_truck as (
    select k.plate, sum(t.trips)::int trips, count(distinct t.date)::int days
    from trip t join public.trucks k on k.id = t.truck_id
    group by k.plate having sum(t.trips) > 0
  ),
  per_client as (
    select coalesce(c.name, 'Not on allocation') client, sum(t.trips)::int trips
    from trip t
    left join public.allocation_trucks a on a.id = t.allocation_truck_id
    left join public.allocation_jobs j on j.id = a.job_id
    left join public.clients c on c.id = j.client_id
    group by 1 having sum(t.trips) > 0
  )
  select jsonb_build_object(
    'days', (select coalesce(jsonb_agg(jsonb_build_object('date', d, 'trips', trips, 'allocated', allocated,
                                                          'working', working, 'replaced', replaced, 'idle', idle) order by d), '[]') from per_day),
    'trucks', (select coalesce(jsonb_agg(jsonb_build_object('plate', plate, 'trips', trips, 'days', days) order by trips desc, plate), '[]') from per_truck),
    'clients', (select coalesce(jsonb_agg(jsonb_build_object('client', client, 'trips', trips) order by trips desc, client), '[]') from per_client)
  ) into v;
  return v;
end
$$;
-- 20261217195843 zero_trip_reasons
-- 0 trips needs a reason, even when bags/units are entered (e.g. "Offloading" with 640 bags).
-- New NIL reasons: loading, offloading, waiting_fuel.
-- Old lines are not changed: a 0-trip line saved without a reason stays as it is (the screen shows it amber).
-- Totals are not changed here (see the double-count note in the Phase 1 report).

alter table public.trip_lines drop constraint if exists trip_lines_nil_reason_check;
alter table public.trip_lines add constraint trip_lines_nil_reason_check
  check (nil_reason in ('breakdown', 'no_cargo', 'waiting', 'driver_absent', 'loading', 'offloading', 'waiting_fuel', 'other'));

-- save_trip_lines: copied from 20261210000500_whole_day_shift.sql. Only the NIL reason rules change:
--   * the allowed list adds loading, offloading, waiting_fuel
--   * trips = 0 (not on the road) needs a reason even with units
--   * the reason is kept when units > 0 and trips = 0
create or replace function public.save_trip_lines(p jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid      uuid := auth.uid();
  v_date     date;
  v_base     text := p ->> 'base_id';
  v_shift    text := p ->> 'shift';
  v_truck    uuid;
  v_plate    text;
  v_alloc    uuid;
  v_client   uuid;
  v_report   uuid;
  v_confirm  text[];
  v_errors   jsonb := '[]'::jsonb;
  v_ids      uuid[];
  v_trips    int;
  v_units    numeric;
  v_new      uuid;
  r          record;
begin
  begin
    v_date  := (p ->> 'date')::date;
    v_truck := nullif(p ->> 'truck_id', '')::uuid;
  exception when others then
    v_date := null;
  end;

  if v_uid is null or v_date is null or v_base is null
     or not app.can_write_shift(v_base, v_date) then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'code', 'forbidden', 'message', 'You can''t enter shift reports for this base on this date.')));
  end if;
  if v_shift is null or not app.shift_ok(v_base, v_shift) then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'field', 'shift', 'code', 'required', 'message', app.shift_hint(v_base))));
  end if;
  if v_date > app.today() then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'field', 'date', 'code', 'future', 'message', 'That shift hasn''t happened yet.')));
  end if;
  -- Rule 7: Night and 3rd shift (23:00 - 05:30) run past midnight
  if v_shift in ('Night', '3rd') and not app.night_shift_started(v_date, now()) then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'field', 'date', 'code', 'night_shift_date',
      'message', 'Tonight''s ' || v_shift || ' shift hasn''t started yet. A ' || v_shift
                 || ' shift report posted in the morning belongs to ' || to_char(v_date - 1, 'DD/MM/YYYY') || '.')));
  end if;

  select k.plate into v_plate from public.trucks k where k.id = v_truck;
  if v_plate is null then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'field', 'truck', 'code', 'required', 'message', 'Choose a truck.')));
  end if;

  -- Rule 9: the truck's active line on the allocation this shift works to (if any):
  -- the shift's own allocation, else the whole day's, else the latest earlier shift's
  select a.id, j.client_id into v_alloc, v_client
  from public.allocation_trucks a join public.allocation_jobs j on j.id = a.job_id
  where a.truck_id = v_truck and a.date = v_date and a.base_id = v_base and a.status = 'active'
    and a.slot = app.effective_slot(v_date, v_base, v_shift)
  limit 1;

  select coalesce(array_agg(app.normalize_ref(x)), '{}') into v_confirm
  from jsonb_array_elements_text(coalesce(p -> 'confirm_containers', '[]'::jsonb)) x;

  select r2.id into v_report from public.shift_reports r2
  where r2.date = v_date and r2.shift = v_shift and r2.base_id = v_base;

  if exists (select 1 from public.shift_reports r2 where r2.id = v_report and r2.closed_at is not null) then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'code', 'closed',
      'message', 'This shift report is closed. Ask someone who can reopen shift reports to make changes.')));
  end if;

  drop table if exists pg_temp._lines, pg_temp._mine;

  -- the truck's lines already saved in this shift report (replaced by this save)
  create temp table _mine on commit drop as
  select t.id from public.trip_lines t
  where t.shift_report_id = v_report and t.truck_id = v_truck;

  create temp table _lines on commit drop as
  select (l.ord - 1)::int                                   as li,
         nullif(l.v ->> 'id', '')::uuid                     as id,
         nullif(l.v ->> 'trips', '')::numeric               as trips_in,
         nullif(l.v ->> 'units', '')::numeric               as units,
         nullif(l.v ->> 'unit_type', '')                    as unit_type,
         app.normalize_ref(l.v ->> 'container_no')          as container_no,
         app.normalize_ref(l.v ->> 'dn_or_gate_pass')       as dn,
         nullif(l.v ->> 'weight_t', '')::numeric            as weight_t,
         nullif(trim(l.v ->> 'remarks'), '')                as remarks,
         nullif(l.v ->> 'nil_reason', '')                   as nil_reason,
         coalesce((l.v ->> 'on_road')::boolean, false)      as on_road,
         null::int                                          as trips
  from jsonb_array_elements(coalesce(p -> 'lines', '[]'::jsonb)) with ordinality l(v, ord);

  -- ---- checks on each line ---------------------------------------------------
  for r in select * from pg_temp._lines x
           where x.id is not null and x.id not in (select m.id from pg_temp._mine m) loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'trips', 'code', 'row_stale',
      'message', 'This line was changed by someone else. Reload the page.');
  end loop;
  for r in select * from pg_temp._lines x where x.unit_type is not null
           and x.unit_type not in ('containers', 'coils', 'bags') loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'unit_type', 'code', 'invalid',
      'message', 'Unknown unit type.');
  end loop;
  for r in select * from pg_temp._lines x
           where x.trips_in < 0 or x.trips_in <> trunc(x.trips_in) or x.trips_in > 50 loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'trips', 'code', 'invalid',
      'message', 'Trips must be a whole number from 0 to 50.');
  end loop;
  for r in select * from pg_temp._lines x where x.units < 0 or x.units > 10000 loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'units', 'code', 'invalid',
      'message', 'Check the number of units.');
  end loop;
  for r in select * from pg_temp._lines x where x.weight_t < 0 or x.weight_t > 200 loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'weight_t', 'code', 'invalid',
      'message', 'Weight is in tonnes (0 to 200).');
  end loop;
  for r in select * from pg_temp._lines x
           where x.trips_in is null and x.units is null and x.unit_type is distinct from 'bags' loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'trips', 'code', 'required',
      'message', 'Enter the trips (0 = NIL).');
  end loop;
  if jsonb_array_length(v_errors) > 0 then
    return jsonb_build_object('ok', false, 'errors', v_errors);
  end if;

  -- ---- Rule 8: units -----------------------------------------------------------
  update pg_temp._lines x set
    trips = case x.unit_type
              when 'containers' then coalesce(x.units, x.trips_in)::int
              when 'bags' then coalesce(x.trips_in::int, app.loads_for_bags(x.units))
              else coalesce(x.trips_in, 0)::int
            end,
    units = case x.unit_type
              when 'containers' then coalesce(x.units, x.trips_in)
              else x.units
            end
  where true;  -- Supabase (pg_safeupdate) refuses an UPDATE without WHERE
  for r in select * from pg_temp._lines x where x.unit_type = 'containers' and x.units <> trunc(x.units) loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'units', 'code', 'invalid',
      'message', 'Containers must be a whole number.');
  end loop;
  -- NIL: say why the truck didn't work
  for r in select * from pg_temp._lines x where x.nil_reason is not null
           and x.nil_reason not in ('breakdown', 'no_cargo', 'waiting', 'driver_absent', 'loading', 'offloading', 'waiting_fuel', 'other') loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'nil_reason', 'code', 'invalid',
      'message', 'Choose a reason from the list.');
  end loop;
  -- still on the road: needs the trips it is carrying
  for r in select * from pg_temp._lines x where x.on_road and x.trips = 0 and coalesce(x.units, 0) = 0 loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'trips', 'code', 'required',
      'message', 'A trip on the road: enter its trips (at least 1).');
  end loop;
  -- a trip that already arrived here from an earlier shift can't go back on the road
  for r in select x.* from pg_temp._lines x join public.trip_lines t on t.id = x.id
           where x.on_road and t.arrived_at is not null loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'on_road', 'code', 'arrived',
      'message', 'This trip has already arrived.');
  end loop;
  for r in select * from pg_temp._lines x
           where x.trips = 0 and x.nil_reason is null and not x.on_road loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'nil_reason', 'code', 'required',
      'message', case when coalesce(r.units, 0) > 0 then '0 trips: say why (for example Loading or Offloading).'
                      else 'NIL: say why the truck didn''t work.' end);
  end loop;
  for r in select * from pg_temp._lines x where x.nil_reason = 'other' and x.remarks is null loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'remarks', 'code', 'required',
      'message', 'Type the reason in Remarks.');
  end loop;
  update pg_temp._lines x set nil_reason = null where x.trips > 0 or x.on_road;

  for r in select * from pg_temp._lines x where x.unit_type = 'bags' and x.trips > 0 and coalesce(x.units, 0) = 0 loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'units', 'code', 'required',
      'message', 'Enter the number of bags.');
  end loop;

  -- ---- Rule 4: DN / gate pass unique forever ----------------------------------
  for r in select x.li, x.dn from pg_temp._lines x
           where x.dn is not null
             and exists (select 1 from pg_temp._lines y where y.dn = x.dn and y.li < x.li) loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'dn_or_gate_pass', 'code', 'dn_duplicate',
      'message', r.dn || ' is twice on this truck.');
  end loop;
  for r in
    select distinct on (x.li) x.li, x.dn, t.date, t.shift, k.plate
    from pg_temp._lines x
    join public.trip_lines t on t.dn_or_gate_pass = x.dn
    join public.trucks k on k.id = t.truck_id
    where x.dn is not null and t.id not in (select m.id from pg_temp._mine m)
    order by x.li, t.date
  loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'dn_or_gate_pass', 'code', 'dn_used',
      'message', r.dn || ' was used on ' || to_char(r.date, 'DD/MM') || ' for ' || r.plate
                 || ' (' || r.shift || ' shift).');
  end loop;

  if jsonb_array_length(v_errors) > 0 then
    return jsonb_build_object('ok', false, 'errors', v_errors);
  end if;

  -- ---- Rule 5: container already reported on this truck for this client -------
  for r in
    select distinct on (x.li) x.li, x.container_no, t.date, t.shift
    from pg_temp._lines x
    join public.trip_lines t
      on t.container_no = x.container_no and t.truck_id = v_truck
     and t.date between v_date - 2 and v_date
    left join public.allocation_trucks a on a.id = t.allocation_truck_id
    left join public.allocation_jobs j on j.id = a.job_id
    where x.container_no is not null
      and t.id not in (select m.id from pg_temp._mine m)
      and j.client_id is not distinct from v_client
      and not (x.container_no = any (v_confirm))
    order by x.li, t.date desc
  loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'container_no', 'code', 'container_repeat',
      'can_confirm', true, 'container', r.container_no,
      'message', 'Container ' || r.container_no || ' was already reported for ' || v_plate || ' on '
                 || to_char(r.date, 'DD/MM') || ' (' || r.shift || ' shift). Count it again?');
  end loop;
  -- the same container twice on this truck in this save
  for r in select x.li, x.container_no from pg_temp._lines x
           where x.container_no is not null and not (x.container_no = any (v_confirm))
             and exists (select 1 from pg_temp._lines y where y.container_no = x.container_no and y.li < x.li) loop
    v_errors := v_errors || jsonb_build_object('line', r.li, 'field', 'container_no', 'code', 'container_repeat',
      'can_confirm', true, 'container', r.container_no,
      'message', 'Container ' || r.container_no || ' is twice on this truck. Count it again?');
  end loop;

  if jsonb_array_length(v_errors) > 0 then
    return jsonb_build_object('ok', false, 'errors', v_errors);
  end if;

  -- ---- write -------------------------------------------------------------------
  begin
    if v_report is null then
      insert into public.shift_reports (date, shift, base_id) values (v_date, v_shift, v_base)
      on conflict (date, shift, base_id) do nothing
      returning id into v_report;
      if v_report is null then
        select r2.id into v_report from public.shift_reports r2
        where r2.date = v_date and r2.shift = v_shift and r2.base_id = v_base;
      end if;
    end if;

    delete from public.trip_lines t
     where t.id in (select m.id from pg_temp._mine m)
       and t.id not in (select x.id from pg_temp._lines x where x.id is not null);

    -- free DN numbers first so two lines can swap them
    update public.trip_lines t set dn_or_gate_pass = null
      from pg_temp._lines x
     where x.id = t.id and t.dn_or_gate_pass is distinct from x.dn;

    -- On the road: the numbers wait in road_* and count 0 until the trip arrives (mark_trip_arrived).
    -- A trip that arrived from an earlier shift keeps the allocation it left on.
    update public.trip_lines t
       set trips = case when x.on_road then 0 else x.trips end,
           units = case when x.on_road then null else x.units end,
           weight_t = case when x.on_road then null else x.weight_t end,
           road_trips = case when x.on_road then x.trips end,
           road_units = case when x.on_road then x.units end,
           road_weight_t = case when x.on_road then x.weight_t end,
           on_road = x.on_road,
           started_date = case when x.on_road then coalesce(t.started_date, v_date) else t.started_date end,
           started_shift = case when x.on_road then coalesce(t.started_shift, v_shift) else t.started_shift end,
           unit_type = x.unit_type, container_no = x.container_no,
           dn_or_gate_pass = x.dn, remarks = x.remarks, nil_reason = x.nil_reason,
           allocation_truck_id = case when t.arrived_at is not null then t.allocation_truck_id else v_alloc end
      from pg_temp._lines x
     where x.id = t.id;

    v_ids := '{}';
    for r in select * from pg_temp._lines x order by x.li loop
      if r.id is null then
        insert into public.trip_lines (shift_report_id, truck_id, allocation_truck_id, trips, units, unit_type,
                                       container_no, dn_or_gate_pass, weight_t, remarks, nil_reason, created_at,
                                       on_road, road_trips, road_units, road_weight_t, started_date, started_shift)
        values (v_report, v_truck, v_alloc,
                case when r.on_road then 0 else r.trips end, case when r.on_road then null else r.units end, r.unit_type,
                r.container_no, r.dn, case when r.on_road then null else r.weight_t end, r.remarks, r.nil_reason,
                clock_timestamp(),  -- keeps the lines in order
                r.on_road, case when r.on_road then r.trips end, case when r.on_road then r.units end,
                case when r.on_road then r.weight_t end,
                case when r.on_road then v_date end, case when r.on_road then v_shift end)
        returning id into v_new;
        v_ids := v_ids || v_new;
      else
        v_ids := v_ids || r.id;
      end if;
    end loop;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object(
      'field', 'dn_or_gate_pass', 'code', 'conflict',
      'message', 'That DN / gate pass number was just saved by someone else. Reload and check it.')));
  end;

  select coalesce(sum(t.trips), 0), sum(t.units)
    into v_trips, v_units
  from public.trip_lines t where t.shift_report_id = v_report and t.truck_id = v_truck;

  return jsonb_build_object('ok', true, 'line_ids', coalesce(to_jsonb(v_ids), '[]'::jsonb),
                            'trips', v_trips, 'units', v_units, 'on_allocation', v_alloc is not null);
end
$$;
-- 20261217205222 ethos_mapping
-- Stage 1A: Ethos data and one-time mapping (built 17/12/2026, NOT applied to production).
--
--  1. Source system: every Ethos copy records which Ethos it came from ('ethos-apft' = Autoports
--     Freight Terminal), so a second Ethos can be added later.
--  2. Amended Job Files (SAL-ORD-2026-00164-1): the job_file check accepts them, and choosing a
--     Job File stores its newest live version.
--  3. Cargo owner spellings: every customer and consignee name seen on Ethos orders and notes is
--     listed once, waiting for approval. Someone with Master data says which client it is, or that
--     it is not a cargo owner (banks, "TO ORDER", Autoports). Nothing is merged automatically.
--  4. Ethos IDs for drivers and trailers, several per driver or trailer allowed. Missing ones can be
--     imported from the list, one by one; the base is whatever the person picks (none is assumed).
--  5. Who and when: decisions keep decided_by / decided_at, and people's changes go to the audit
--     log. Rows the sync adds (no signed-in user) are not audited.
--
-- Not here (blocked): Customers and Sales Invoices. The Ethos key answers 403 for both (checked
-- 17/12/2026 with ethos-check mode "access").

-- ===========================================================================
-- 1. Source system
-- ===========================================================================
alter table public.ethos_sales_orders   add column source_system text not null default 'ethos-apft';
alter table public.ethos_delivery_notes add column source_system text not null default 'ethos-apft';
alter table public.ethos_delivery_trips add column source_system text not null default 'ethos-apft';

-- ===========================================================================
-- 2. Amended Job Files
-- ===========================================================================
alter table public.allocation_trucks drop constraint allocation_trucks_job_file_check;
alter table public.allocation_trucks add constraint allocation_trucks_job_file_check
  check (job_file ~ '^[A-Z]{2,5}-[A-Z]{2,5}-\d{4}-\d{3,6}(-\d{1,3})?$');

-- SAL-ORD-2026-00164-1 -> SAL-ORD-2026-00164
create or replace function app.job_file_base(p text) returns text
language sql immutable parallel safe set search_path = ''
as $$ select regexp_replace(upper(trim(p)), '^([A-Z]{2,5}-[A-Z]{2,5}-\d{4}-\d{3,6})-\d{1,3}$', '\1') $$;

-- The newest version of a Job File that is not cancelled (docstatus < 2), or null if none.
create or replace function app.job_file_current(p text) returns text
language sql stable security definer set search_path = ''
as $$
  select o.name
    from public.ethos_sales_orders o
   where app.job_file_base(o.name) = app.job_file_base(p) and o.docstatus < 2
   order by coalesce(substring(o.name from '^[A-Z]{2,5}-[A-Z]{2,5}-\d{4}-\d{3,6}-(\d{1,3})$')::int, 0) desc
   limit 1
$$;

-- Same as 20261216000300, except: an amended Job File is stored as its newest version.
create or replace function public.set_job_file(p_line uuid, p_job_file text, p_whole_job boolean default false)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  a public.allocation_trucks;
  v_file text := nullif(upper(trim(coalesce(p_job_file, ''))), '');
  r record;
  n int := 0;
begin
  select * into a from public.allocation_trucks t where t.id = p_line and t.status = 'active';
  if a.id is null then
    return jsonb_build_object('ok', false, 'error', 'This truck is no longer on the job. Reload the page.');
  end if;
  if not (app.can_write_allocations(a.base_id, a.date) or app.has_perm('job_control')) then
    return jsonb_build_object('ok', false, 'error', 'You can''t change allocations for this base on this date.');
  end if;
  if v_file is not null then
    v_file := coalesce(app.job_file_current(v_file), v_file);
  end if;
  if v_file is not null and not exists (select 1 from public.ethos_sales_orders o where o.name = v_file and o.docstatus = 1) then
    return jsonb_build_object('ok', false, 'error', 'Job File ' || v_file || ' was not found in Ethos.');
  end if;
  for r in
    select t.id, t.job_file, k.plate from public.allocation_trucks t join public.trucks k on k.id = t.truck_id
     where t.status = 'active' and (t.id = p_line or (p_whole_job and t.job_id = a.job_id))
       and t.job_file is distinct from v_file
  loop
    update public.allocation_trucks t set job_file = v_file, updated_at = now() where t.id = r.id;
    insert into public.allocation_changes (date, base_id, job_id, allocation_truck_id, kind, detail)
    values (a.date, a.base_id, a.job_id, r.id, 'job_file_changed',
            r.plate || ': Job File ' || coalesce(r.job_file, 'none') || ' → ' || coalesce(v_file, 'none'));
    n := n + 1;
  end loop;
  return jsonb_build_object('ok', true, 'changed', n, 'job_file', v_file);
end
$$;
revoke all on function public.set_job_file(uuid, text, boolean) from public, anon;
grant execute on function public.set_job_file(uuid, text, boolean) to authenticated;

-- ===========================================================================
-- 3. Cargo owner spellings
-- ===========================================================================
-- Capitals, spaces and punctuation ignored: "Green Eye Energy Epz Limited" -> GREENEYEENERGYEPZLIMITED
create or replace function app.name_key(p text) returns text
language sql immutable parallel safe set search_path = ''
as $$ select nullif(upper(regexp_replace(coalesce(p, ''), '[^A-Za-z0-9]', '', 'g')), '') $$;

create table public.client_ethos_names (
  id             uuid primary key default gen_random_uuid(),
  source_system  text not null default 'ethos-apft',
  ethos_name     text not null check (length(trim(ethos_name)) > 0),
  name_key       text generated always as (app.name_key(ethos_name)) stored,
  kind           text not null default 'pending' check (kind in ('pending', 'owner', 'not_owner')),
  client_id      uuid references public.clients (id),
  decided_by     uuid references public.profiles (id),
  decided_at     timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (source_system, ethos_name),
  check ((kind = 'owner') = (client_id is not null)),
  check ((kind = 'pending') = (decided_at is null))
);
create index client_ethos_names_client_idx on public.client_ethos_names (client_id) where client_id is not null;

-- New spellings arrive with the sync and wait for approval.
create or replace function app.ethos_note_client_names() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.client_ethos_names (source_system, ethos_name)
  select new.source_system, trim(x) from unnest(array[new.customer_name, new.consignee]) x
   where length(trim(coalesce(x, ''))) > 0
  on conflict (source_system, ethos_name) do nothing;
  return new;
end
$$;
create trigger client_ethos_names after insert or update of customer_name, consignee on public.ethos_sales_orders
  for each row execute function app.ethos_note_client_names();
create trigger client_ethos_names after insert or update of customer_name, consignee on public.ethos_delivery_notes
  for each row execute function app.ethos_note_client_names();

insert into public.client_ethos_names (source_system, ethos_name)
select distinct s, trim(n) from (
  select source_system s, customer_name n from public.ethos_sales_orders
  union all select source_system, consignee from public.ethos_sales_orders
  union all select source_system, customer_name from public.ethos_delivery_notes
  union all select source_system, consignee from public.ethos_delivery_notes
) x where length(trim(coalesce(n, ''))) > 0
on conflict (source_system, ethos_name) do nothing;

-- ===========================================================================
-- 4. Ethos IDs for drivers and trailers
-- ===========================================================================
create table public.driver_ethos_ids (
  id             uuid primary key default gen_random_uuid(),
  driver_id      uuid not null references public.drivers (id) on delete cascade,
  source_system  text not null default 'ethos-apft',
  ethos_id       text not null check (length(trim(ethos_id)) > 0),   -- HR-DRI-2026-00060
  ethos_name     text,
  linked_by      uuid references public.profiles (id),
  linked_at      timestamptz not null default now(),
  unique (source_system, ethos_id)
);
create index driver_ethos_ids_driver_idx on public.driver_ethos_ids (driver_id);

create table public.trailer_ethos_ids (
  id             uuid primary key default gen_random_uuid(),
  trailer_id     uuid not null references public.trailers (id) on delete cascade,
  source_system  text not null default 'ethos-apft',
  ethos_id       text not null check (length(trim(ethos_id)) > 0),   -- the trailer as Ethos has it, e.g. ZJ3227
  linked_by      uuid references public.profiles (id),
  linked_at      timestamptz not null default now(),
  unique (source_system, ethos_id)
);
create index trailer_ethos_ids_trailer_idx on public.trailer_ethos_ids (trailer_id);

-- ===========================================================================
-- 5. Access, audit
-- ===========================================================================
alter table public.client_ethos_names enable row level security;
alter table public.driver_ethos_ids enable row level security;
alter table public.trailer_ethos_ids enable row level security;

-- Spellings: Master data (who maps them) and Job control. Written only through the functions below.
create policy client_ethos_names_read on public.client_ethos_names for select to authenticated
  using ((select app.has_perm('master_data') or app.has_perm('job_control')));
-- Ethos IDs: everyone signed in may read them, like drivers and trailers.
create policy driver_ethos_ids_read on public.driver_ethos_ids for select to authenticated
  using ((select app.is_active_user()));
create policy trailer_ethos_ids_read on public.trailer_ethos_ids for select to authenticated
  using ((select app.is_active_user()));

grant select on public.client_ethos_names, public.driver_ethos_ids, public.trailer_ethos_ids to authenticated;
grant all on public.client_ethos_names, public.driver_ethos_ids, public.trailer_ethos_ids to service_role;

create trigger set_updated_at before update on public.client_ethos_names
  for each row execute function app.set_updated_at();
-- People's decisions only: the sync adds spellings with no signed-in user.
create trigger audit after insert or update or delete on public.client_ethos_names
  for each row when (auth.uid() is not null) execute function app.audit();
create trigger audit after insert or update or delete on public.driver_ethos_ids
  for each row execute function app.audit();
create trigger audit after insert or update or delete on public.trailer_ethos_ids
  for each row execute function app.audit();

create or replace function app.require_master_data() returns void
language plpgsql stable set search_path = ''
as $$
begin
  if not app.has_perm('master_data') then
    raise exception 'You need the Master data permission to map Ethos names.' using errcode = '42501';
  end if;
end
$$;

-- ===========================================================================
-- 6. Lists for the mapping screen (Master data). Names and counts only: no billing, no amounts.
-- ===========================================================================
create or replace function public.client_ethos_name_list() returns table (
  id uuid, source_system text, ethos_name text, name_key text, kind text, client_id uuid, client_name text,
  decided_by_name text, decided_at timestamptz, as_customer int, as_consignee int, last_seen date
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_master_data();
  return query
  with uses as (
    select o.source_system s, trim(o.customer_name) n, 1 c, 0 k, (o.created_at at time zone 'Africa/Nairobi')::date d from public.ethos_sales_orders o
    union all select o.source_system, trim(o.consignee), 0, 1, (o.created_at at time zone 'Africa/Nairobi')::date from public.ethos_sales_orders o
    union all select n.source_system, trim(n.customer_name), 1, 0, n.posting_date from public.ethos_delivery_notes n
    union all select n.source_system, trim(n.consignee), 0, 1, n.posting_date from public.ethos_delivery_notes n
  ), agg as (
    select s, n, sum(c)::int c, sum(k)::int k, max(d) d from uses where n is not null group by s, n
  )
  select p.id, p.source_system, p.ethos_name, p.name_key, p.kind, p.client_id, c.name, pr.full_name, p.decided_at,
         coalesce(a.c, 0), coalesce(a.k, 0), a.d
    from public.client_ethos_names p
    left join agg a on a.s = p.source_system and a.n = p.ethos_name
    left join public.clients c on c.id = p.client_id
    left join public.profiles pr on pr.id = p.decided_by
   order by (p.kind = 'pending') desc, a.d desc nulls last, p.ethos_name;
end
$$;

create or replace function public.ethos_driver_list() returns table (
  source_system text, ethos_id text, ethos_name text, notes int, trips int, last_seen date,
  plates text[], truck_bases text[], driver_id uuid, driver_name text, linked_by_name text, linked_at timestamptz
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_master_data();
  return query
  with uses as (
    select n.source_system s, n.driver e, n.driver_name nm, 1 dn, 0 dt, n.posting_date d, n.truck_id, n.plate
      from public.ethos_delivery_notes n where n.driver is not null and n.docstatus < 2
    union all
    select t.source_system, t.driver, t.driver_name, 0, 1, (t.departure_time at time zone 'Africa/Nairobi')::date, t.truck_id, t.plate
      from public.ethos_delivery_trips t where t.driver is not null and t.docstatus < 2
  ), agg as (
    select u.s, u.e, (array_agg(u.nm order by u.d desc nulls last) filter (where u.nm is not null))[1] nm,
           sum(u.dn)::int dn, sum(u.dt)::int dt, max(u.d) d,
           (array_agg(distinct u.plate) filter (where u.plate is not null))[1:6] plates,
           array_agg(distinct k.base_id) filter (where k.base_id is not null) bases
      from uses u left join public.trucks k on k.id = u.truck_id
     group by u.s, u.e
  )
  select a.s, a.e, a.nm, a.dn, a.dt, a.d, a.plates, a.bases, l.driver_id, dr.full_name, pr.full_name, l.linked_at
    from agg a
    left join public.driver_ethos_ids l on l.source_system = a.s and l.ethos_id = a.e
    left join public.drivers dr on dr.id = l.driver_id
    left join public.profiles pr on pr.id = l.linked_by
   order by (l.id is null) desc, a.d desc nulls last, a.nm;
end
$$;

create or replace function public.ethos_trailer_list() returns table (
  source_system text, ethos_id text, notes int, trips int, last_seen date, plates text[],
  trailer_id uuid, trailer_plate text, linked_by_name text, linked_at timestamptz
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_master_data();
  return query
  with uses as (
    select n.source_system s, trim(n.trailer) e, 1 dn, 0 dt, n.posting_date d, n.plate
      from public.ethos_delivery_notes n where length(trim(coalesce(n.trailer, ''))) > 0 and n.docstatus < 2
    union all
    select t.source_system, trim(t.trailer), 0, 1, (t.departure_time at time zone 'Africa/Nairobi')::date, t.plate
      from public.ethos_delivery_trips t where length(trim(coalesce(t.trailer, ''))) > 0 and t.docstatus < 2
  ), agg as (
    select u.s, u.e, sum(u.dn)::int dn, sum(u.dt)::int dt, max(u.d) d,
           (array_agg(distinct u.plate) filter (where u.plate is not null))[1:6] plates
      from uses u group by u.s, u.e
  )
  select a.s, a.e, a.dn, a.dt, a.d, a.plates, l.trailer_id, tr.plate, pr.full_name, l.linked_at
    from agg a
    left join public.trailer_ethos_ids l on l.source_system = a.s and l.ethos_id = a.e
    left join public.trailers tr on tr.id = l.trailer_id
    left join public.profiles pr on pr.id = l.linked_by
   order by (l.id is null) desc, a.d desc nulls last, a.e;
end
$$;

-- ===========================================================================
-- 7. Decisions (Master data). Each keeps who and when; each is audited.
-- ===========================================================================
-- p_kind: 'owner' (with p_client), 'not_owner', or 'pending' (undo).
create or replace function public.map_ethos_name(p_id uuid, p_kind text, p_client uuid default null) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v public.client_ethos_names;
begin
  perform app.require_master_data();
  select * into v from public.client_ethos_names where id = p_id;
  if v.id is null then return jsonb_build_object('ok', false, 'error', 'This spelling was not found.'); end if;
  if p_kind not in ('owner', 'not_owner', 'pending') then
    return jsonb_build_object('ok', false, 'error', 'Choose a client, "Not a cargo owner" or "Undo".');
  end if;
  if p_kind = 'owner' and not exists (select 1 from public.clients c where c.id = p_client and c.active and c.merged_into_id is null) then
    return jsonb_build_object('ok', false, 'error', 'Choose an active client.');
  end if;
  update public.client_ethos_names p
     set kind = p_kind,
         client_id = case when p_kind = 'owner' then p_client end,
         decided_by = case when p_kind = 'pending' then null else auth.uid() end,
         decided_at = case when p_kind = 'pending' then null else now() end
   where p.id = p_id;
  return jsonb_build_object('ok', true);
end
$$;

-- Link an Ethos driver ID to a driver in Ops, or unlink it (p_driver null).
create or replace function public.link_ethos_driver(p_ethos_id text, p_driver uuid, p_ethos_name text default null,
                                                    p_source text default 'ethos-apft') returns jsonb
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.require_master_data();
  if p_driver is null then
    delete from public.driver_ethos_ids where source_system = p_source and ethos_id = trim(p_ethos_id);
    return jsonb_build_object('ok', true);
  end if;
  if not exists (select 1 from public.drivers d where d.id = p_driver and d.merged_into_id is null) then
    return jsonb_build_object('ok', false, 'error', 'Choose a driver from the list.');
  end if;
  insert into public.driver_ethos_ids (driver_id, source_system, ethos_id, ethos_name, linked_by)
  values (p_driver, p_source, trim(p_ethos_id), nullif(trim(coalesce(p_ethos_name, '')), ''), auth.uid())
  on conflict (source_system, ethos_id) do update
    set driver_id = excluded.driver_id, ethos_name = excluded.ethos_name, linked_by = excluded.linked_by, linked_at = now()
    where driver_ethos_ids.driver_id is distinct from excluded.driver_id;
  return jsonb_build_object('ok', true);
end
$$;

-- Add a driver Ethos has and Ops doesn't, and link it. The base is what the person chose (may be none).
create or replace function public.import_ethos_driver(p_ethos_id text, p_name text, p_phone text default null,
                                                      p_base text default null, p_source text default 'ethos-apft') returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_id uuid;
begin
  perform app.require_master_data();
  if length(trim(coalesce(p_name, ''))) = 0 then
    return jsonb_build_object('ok', false, 'error', 'The driver needs a name.');
  end if;
  if exists (select 1 from public.driver_ethos_ids where source_system = p_source and ethos_id = trim(p_ethos_id)) then
    return jsonb_build_object('ok', false, 'error', 'This Ethos driver is already linked.');
  end if;
  if p_base is not null and not exists (select 1 from public.bases b where b.id = p_base) then
    return jsonb_build_object('ok', false, 'error', 'Unknown base.');
  end if;
  insert into public.drivers (full_name, phone, base_id)
  values (trim(p_name), nullif(trim(coalesce(p_phone, '')), ''), p_base) returning id into v_id;
  insert into public.driver_ethos_ids (driver_id, source_system, ethos_id, ethos_name, linked_by)
  values (v_id, p_source, trim(p_ethos_id), trim(p_name), auth.uid());
  return jsonb_build_object('ok', true, 'driver_id', v_id);
end
$$;

create or replace function public.link_ethos_trailer(p_ethos_id text, p_trailer uuid, p_source text default 'ethos-apft') returns jsonb
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.require_master_data();
  if p_trailer is null then
    delete from public.trailer_ethos_ids where source_system = p_source and ethos_id = trim(p_ethos_id);
    return jsonb_build_object('ok', true);
  end if;
  if not exists (select 1 from public.trailers t where t.id = p_trailer and t.merged_into_id is null) then
    return jsonb_build_object('ok', false, 'error', 'Choose a trailer from the list.');
  end if;
  insert into public.trailer_ethos_ids (trailer_id, source_system, ethos_id, linked_by)
  values (p_trailer, p_source, trim(p_ethos_id), auth.uid())
  on conflict (source_system, ethos_id) do update
    set trailer_id = excluded.trailer_id, linked_by = excluded.linked_by, linked_at = now()
    where trailer_ethos_ids.trailer_id is distinct from excluded.trailer_id;
  return jsonb_build_object('ok', true);
end
$$;

-- Add a trailer Ethos has and Ops doesn't (plate as Ethos has it, without spaces), and link it.
create or replace function public.import_ethos_trailer(p_ethos_id text, p_source text default 'ethos-apft') returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_plate text := app.normalize_plate(p_ethos_id); v_id uuid;
begin
  perform app.require_master_data();
  if v_plate is null or v_plate !~ '^[A-Z0-9]{3,12}$' then
    return jsonb_build_object('ok', false, 'error', 'This is not a trailer plate Ops can store.');
  end if;
  if exists (select 1 from public.trailer_ethos_ids where source_system = p_source and ethos_id = trim(p_ethos_id)) then
    return jsonb_build_object('ok', false, 'error', 'This Ethos trailer is already linked.');
  end if;
  select id into v_id from public.trailers where plate = v_plate;
  if v_id is not null then
    return jsonb_build_object('ok', false, 'error', 'Trailer ' || v_plate || ' is already in Ops: link it instead.');
  end if;
  insert into public.trailers (plate) values (v_plate) returning id into v_id;
  insert into public.trailer_ethos_ids (trailer_id, source_system, ethos_id, linked_by)
  values (v_id, p_source, trim(p_ethos_id), auth.uid());
  return jsonb_build_object('ok', true, 'trailer_id', v_id);
end
$$;

do $$
declare f text;
begin
  foreach f in array array['public.client_ethos_name_list()', 'public.ethos_driver_list()', 'public.ethos_trailer_list()',
                           'public.map_ethos_name(uuid, text, uuid)', 'public.link_ethos_driver(text, uuid, text, text)',
                           'public.import_ethos_driver(text, text, text, text, text)', 'public.link_ethos_trailer(text, uuid, text)',
                           'public.import_ethos_trailer(text, text)']
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end
$$;
grant execute on function app.job_file_base(text), app.job_file_current(text), app.name_key(text),
                          app.require_master_data() to authenticated, service_role;

-- 20261219151323 gps_visit_ongoing
-- GPS site visits stuck as "ongoing" (fix, 19/12).
-- Cause: when the hourly run sees a truck still inside a site, it stores the run time as the leave time and
-- marks the visit ongoing. A later run that saw the truck leave slightly EARLIER than that stored time could
-- not clear it ("ongoing" was only replaced when the new leave time was later), and a visit a later run no
-- longer reports (a few minutes after midnight, or merged into the day before) was never revisited.
-- gps_ingest: copied from 20261217000100_geofence_gaps.sql with two changes in the site visits part:
--   1. a stored ongoing visit takes the leave time and ongoing flag of a newer run whose window goes past
--      the stored leave time (the newer run saw the truck leave);
--   2. after the visits, an ongoing visit of a truck in this run, with its leave time inside the run's window,
--      that the run did not report, is closed (ongoing = false).
-- Nothing else changes. GPS rows only; no people's data.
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
  v_s_arr  timestamptz;
  v_s_left timestamptz;
  v_s_ong  boolean;
  v_left   timestamptz;
  v_ong    boolean;
  v_run_from timestamptz := (p -> 'run' ->> 'from')::timestamptz;
  v_run_to   timestamptz := (p -> 'run' ->> 'to')::timestamptz;
  v_seen   uuid[] := '{}';
  n_daily  int := 0;
  n_visits int := 0;
  n_events int := 0;
  n_pos    int := 0;
  n_stops  int := 0;
  n_trips  int := 0;
  n_skip   int := 0;
begin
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
    select s.id, s.arrived_at, s.left_at, s.ongoing into v_id, v_s_arr, v_s_left, v_s_ong
      from public.site_visits s
     where s.truck_id = r.truck_id and s.geofence_id = r.geofence_id
       and s.arrived_at <= r.left_at + interval '10 minutes'
       and s.left_at >= r.arrived_at - interval '10 minutes'
     order by s.arrived_at
     limit 1;
    if v_id is null then
      insert into public.site_visits (truck_id, geofence_id, geofence_name, site_type, arrived_at, left_at, hours, ongoing)
      values (r.truck_id, r.geofence_id, r.geofence_name, v_type, r.arrived_at, r.left_at,
              round((extract(epoch from r.left_at - r.arrived_at) / 3600)::numeric, 2), r.ongoing)
      returning id into v_id;
    else
      -- change 1: the stored leave time of an ongoing visit was only "still inside at the last run". A newer run
      -- whose window goes past it, reporting an earlier leave time, saw the truck leave: take its time and flag.
      if v_s_ong and v_run_to is not null and v_run_to > v_s_left and r.left_at < v_s_left and r.left_at >= v_s_arr then
        v_left := r.left_at;
        v_ong  := r.ongoing;
      else
        v_left := greatest(v_s_left, r.left_at);
        v_ong  := case when r.left_at >= v_s_left then r.ongoing else v_s_ong end;
      end if;
      update public.site_visits s set
        arrived_at    = least(s.arrived_at, r.arrived_at),
        left_at       = v_left,
        hours         = round((extract(epoch from v_left - least(s.arrived_at, r.arrived_at)) / 3600)::numeric, 2),
        ongoing       = v_ong,
        geofence_name = r.geofence_name,
        site_type     = v_type
      where s.id = v_id
        and (s.arrived_at, s.left_at, s.ongoing, s.geofence_name, s.site_type) is distinct from
            (least(s.arrived_at, r.arrived_at), v_left, v_ong, r.geofence_name, v_type);
    end if;
    v_seen := v_seen || v_id;
    n_visits := n_visits + 1;
  end loop;
  -- change 2: an ongoing visit inside this run's window that the run did not report is over
  -- (only for trucks this run has daily figures for, so a run without a truck's data changes nothing)
  if v_run_from is not null and v_run_to is not null then
    update public.site_visits s set ongoing = false
     where s.ongoing
       and s.left_at >= v_run_from and s.left_at <= v_run_to
       and not (s.id = any (v_seen))
       and s.truck_id in (select t.id from jsonb_array_elements(coalesce(p -> 'daily', '[]')) d
                            join public.trucks t on t.wialon_unit_id = d ->> 'unit' and t.merged_into_id is null);
  end if;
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

-- 20261219153655 ethos_invoices
-- Stage 1A, part 2: Ethos Sales Invoices, Customers and Drivers (built 19/12/2026).
-- The Ethos key can read all three since 19/12/2026 (checked with ethos-check mode "access").
--
--  1. ethos_sales_invoices + ethos_invoice_items: read-only copy of each invoice's number, customer,
--     consignee, dates, status, amended / return links, BL and Job File, and for each line only the
--     linked Job File, delivery note, vehicle and slip reference. NO rates, amounts or totals.
--     Read only with job_control (Finance and dispatchers: no access). Not in the audit log.
--  2. ethos_customers: Ethos's customer list (names, group, type, disabled). Each name joins the
--     cargo-owner spellings waiting for approval (client_ethos_names). Read with Master data or Job control.
--  3. ethos_drivers: Ethos's driver list (ID, name, status, phone). Read with Master data or Job control.
--     The driver mapping list now shows every Ethos driver, with the Ethos phone and status.
--  4. Written only by ethos-sync (service role) through ethos_ingest_extra. The existing ethos_ingest
--     (orders, notes, trips) is not changed.

-- ===========================================================================
-- 1. Invoices
-- ===========================================================================
create table public.ethos_sales_invoices (
  name           text primary key,                  -- ACC-SINV-2026-00287
  source_system  text not null default 'ethos-apft',
  docstatus      int not null,
  status         text,
  customer       text,
  customer_name  text,
  consignee      text,
  posting_date   date,
  due_date       date,
  is_return      boolean not null default false,
  is_debit_note  boolean not null default false,
  return_against text,
  amended_from   text,
  bl_number      text,
  so_name        text,                              -- custom_so
  created_at     timestamptz,
  modified_at    timestamptz,
  synced_at      timestamptz not null default now()
);
create index ethos_sales_invoices_so_idx on public.ethos_sales_invoices (so_name);
create index ethos_sales_invoices_date_idx on public.ethos_sales_invoices (posting_date);

create table public.ethos_invoice_items (
  invoice_name   text not null references public.ethos_sales_invoices (name) on delete cascade,
  idx            int not null,
  so_name        text,                              -- sales_order
  dn_name        text,                              -- delivery_note
  plate          text,                              -- custom_vehicle, normalised
  truck_id       uuid references public.trucks (id),
  slip_ref       text,                              -- custom_delivery_note_ref
  primary key (invoice_name, idx)
);
create index ethos_invoice_items_so_idx on public.ethos_invoice_items (so_name);
create index ethos_invoice_items_dn_idx on public.ethos_invoice_items (dn_name);
create index ethos_invoice_items_truck_idx on public.ethos_invoice_items (truck_id);

-- ===========================================================================
-- 2. Customers, 3. Drivers
-- ===========================================================================
create table public.ethos_customers (
  name           text primary key,
  source_system  text not null default 'ethos-apft',
  customer_name  text,
  customer_group text,
  customer_type  text,
  territory      text,
  disabled       boolean not null default false,
  created_at     timestamptz,
  modified_at    timestamptz,
  synced_at      timestamptz not null default now()
);

create table public.ethos_drivers (
  name           text primary key,                  -- HR-DRI-2026-00060
  source_system  text not null default 'ethos-apft',
  full_name      text,
  status         text,
  phone          text,                              -- cell_number
  created_at     timestamptz,
  modified_at    timestamptz,
  synced_at      timestamptz not null default now()
);

-- Customer names join the spellings waiting for approval.
create or replace function app.ethos_customer_names() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.client_ethos_names (source_system, ethos_name)
  select new.source_system, trim(x) from unnest(array[new.customer_name]) x
   where length(trim(coalesce(x, ''))) > 0
  on conflict (source_system, ethos_name) do nothing;
  return new;
end
$$;
create trigger client_ethos_names after insert or update of customer_name on public.ethos_customers
  for each row execute function app.ethos_customer_names();
create trigger client_ethos_names after insert or update of customer_name, consignee on public.ethos_sales_invoices
  for each row execute function app.ethos_note_client_names();

-- ===========================================================================
-- Access: no audit (Ethos copies). Invoices job_control only.
-- ===========================================================================
alter table public.ethos_sales_invoices enable row level security;
alter table public.ethos_invoice_items enable row level security;
alter table public.ethos_customers enable row level security;
alter table public.ethos_drivers enable row level security;
create policy ethos_sales_invoices_read on public.ethos_sales_invoices for select to authenticated
  using ((select app.has_perm('job_control')));
create policy ethos_invoice_items_read on public.ethos_invoice_items for select to authenticated
  using ((select app.has_perm('job_control')));
create policy ethos_customers_read on public.ethos_customers for select to authenticated
  using ((select app.has_perm('master_data') or app.has_perm('job_control')));
create policy ethos_drivers_read on public.ethos_drivers for select to authenticated
  using ((select app.has_perm('master_data') or app.has_perm('job_control')));
grant select on public.ethos_sales_invoices, public.ethos_invoice_items, public.ethos_customers, public.ethos_drivers to authenticated;
grant all on public.ethos_sales_invoices, public.ethos_invoice_items, public.ethos_customers, public.ethos_drivers to service_role;

-- A truck added to the fleet later links its invoice lines too (same as 20261216000300, plus invoice lines).
create or replace function app.ethos_link_truck() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.ethos_delivery_notes n set truck_id = new.id where n.plate = new.plate and n.truck_id is null;
  update public.ethos_delivery_trips n set truck_id = new.id where n.plate = new.plate and n.truck_id is null;
  update public.ethos_invoice_items n set truck_id = new.id where n.plate = new.plate and n.truck_id is null;
  return new;
end
$$;

-- ===========================================================================
-- 4. Ingest (service role only)
-- ===========================================================================
-- p: {invoices: [{..., items?: [...]}], customers: [...], drivers: [...], state: {doctype: last_modified}}
-- An invoice sent with items replaces its lines; without items its lines are kept.
create or replace function public.ethos_ingest_extra(p jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  d jsonb; i jsonb; k text;
  n_inv int := 0; n_items int := 0; n_cus int := 0; n_drv int := 0;
begin
  for d in select * from jsonb_array_elements(coalesce(p -> 'invoices', '[]')) loop
    insert into public.ethos_sales_invoices as x (name, docstatus, status, customer, customer_name, consignee, posting_date,
      due_date, is_return, is_debit_note, return_against, amended_from, bl_number, so_name, created_at, modified_at, synced_at)
    values (d ->> 'name', (d ->> 'docstatus')::int, d ->> 'status', d ->> 'customer', d ->> 'customer_name', d ->> 'consignee',
      nullif(d ->> 'posting_date', '')::date, nullif(d ->> 'due_date', '')::date,
      coalesce((d ->> 'is_return')::boolean, false), coalesce((d ->> 'is_debit_note')::boolean, false),
      nullif(d ->> 'return_against', ''), nullif(d ->> 'amended_from', ''), d ->> 'bl_number', nullif(d ->> 'so_name', ''),
      nullif(d ->> 'created_at', '')::timestamptz, nullif(d ->> 'modified_at', '')::timestamptz, now())
    on conflict (name) do update set docstatus = excluded.docstatus, status = excluded.status, customer = excluded.customer,
      customer_name = excluded.customer_name, consignee = excluded.consignee, posting_date = excluded.posting_date,
      due_date = excluded.due_date, is_return = excluded.is_return, is_debit_note = excluded.is_debit_note,
      return_against = excluded.return_against, amended_from = excluded.amended_from, bl_number = excluded.bl_number,
      so_name = excluded.so_name, created_at = excluded.created_at, modified_at = excluded.modified_at, synced_at = now();
    if jsonb_typeof(d -> 'items') = 'array' then
      delete from public.ethos_invoice_items where invoice_name = d ->> 'name';
      for i in select * from jsonb_array_elements(d -> 'items') loop
        insert into public.ethos_invoice_items (invoice_name, idx, so_name, dn_name, plate, truck_id, slip_ref)
        values (d ->> 'name', (i ->> 'idx')::int, nullif(i ->> 'so_name', ''), nullif(i ->> 'dn_name', ''),
          app.normalize_plate(i ->> 'plate'),
          (select t.id from public.trucks t where t.plate = app.normalize_plate(i ->> 'plate') and t.merged_into_id is null),
          nullif(i ->> 'slip_ref', ''))
        on conflict (invoice_name, idx) do nothing;
        n_items := n_items + 1;
      end loop;
    end if;
    n_inv := n_inv + 1;
  end loop;

  for d in select * from jsonb_array_elements(coalesce(p -> 'customers', '[]')) loop
    insert into public.ethos_customers as x (name, customer_name, customer_group, customer_type, territory, disabled,
      created_at, modified_at, synced_at)
    values (d ->> 'name', d ->> 'customer_name', d ->> 'customer_group', d ->> 'customer_type', d ->> 'territory',
      coalesce((d ->> 'disabled')::boolean, false), nullif(d ->> 'created_at', '')::timestamptz,
      nullif(d ->> 'modified_at', '')::timestamptz, now())
    on conflict (name) do update set customer_name = excluded.customer_name, customer_group = excluded.customer_group,
      customer_type = excluded.customer_type, territory = excluded.territory, disabled = excluded.disabled,
      created_at = excluded.created_at, modified_at = excluded.modified_at, synced_at = now();
    n_cus := n_cus + 1;
  end loop;

  for d in select * from jsonb_array_elements(coalesce(p -> 'drivers', '[]')) loop
    insert into public.ethos_drivers as x (name, full_name, status, phone, created_at, modified_at, synced_at)
    values (d ->> 'name', d ->> 'full_name', d ->> 'status', nullif(d ->> 'phone', ''),
      nullif(d ->> 'created_at', '')::timestamptz, nullif(d ->> 'modified_at', '')::timestamptz, now())
    on conflict (name) do update set full_name = excluded.full_name, status = excluded.status, phone = excluded.phone,
      created_at = excluded.created_at, modified_at = excluded.modified_at, synced_at = now();
    n_drv := n_drv + 1;
  end loop;

  for k in select jsonb_object_keys(coalesce(p -> 'state', '{}')) loop
    insert into public.ethos_sync_state (doctype, last_modified, updated_at) values (k, p -> 'state' ->> k, now())
    on conflict (doctype) do update set last_modified = excluded.last_modified, updated_at = now();
  end loop;

  return jsonb_build_object('ok', true, 'invoices', n_inv, 'invoice_items', n_items, 'customers', n_cus, 'drivers', n_drv);
end
$$;
revoke all on function public.ethos_ingest_extra(jsonb) from public, anon, authenticated;
grant execute on function public.ethos_ingest_extra(jsonb) to service_role;

-- ===========================================================================
-- Driver mapping list: every Ethos driver (from notes, trips and Ethos's driver list), with the
-- Ethos phone and status. Same as 20261220000100 plus ethos_phone and ethos_status.
-- ===========================================================================
drop function public.ethos_driver_list();
create function public.ethos_driver_list() returns table (
  source_system text, ethos_id text, ethos_name text, notes int, trips int, last_seen date,
  plates text[], truck_bases text[], driver_id uuid, driver_name text, linked_by_name text, linked_at timestamptz,
  ethos_phone text, ethos_status text
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_master_data();
  return query
  with uses as (
    select n.source_system s, n.driver e, n.driver_name nm, 1 dn, 0 dt, n.posting_date d, n.truck_id, n.plate
      from public.ethos_delivery_notes n where n.driver is not null and n.docstatus < 2
    union all
    select t.source_system, t.driver, t.driver_name, 0, 1, (t.departure_time at time zone 'Africa/Nairobi')::date, t.truck_id, t.plate
      from public.ethos_delivery_trips t where t.driver is not null and t.docstatus < 2
    union all
    select r.source_system, r.name, r.full_name, 0, 0, null::date, null::uuid, null::text from public.ethos_drivers r
  ), agg as (
    select u.s, u.e, (array_agg(u.nm order by u.d desc nulls last) filter (where u.nm is not null))[1] nm,
           sum(u.dn)::int dn, sum(u.dt)::int dt, max(u.d) d,
           (array_agg(distinct u.plate) filter (where u.plate is not null))[1:6] plates,
           array_agg(distinct k.base_id) filter (where k.base_id is not null) bases
      from uses u left join public.trucks k on k.id = u.truck_id
     group by u.s, u.e
  )
  select a.s, a.e, coalesce(r.full_name, a.nm), a.dn, a.dt, a.d, a.plates, a.bases, l.driver_id, dr.full_name, pr.full_name, l.linked_at,
         r.phone, r.status
    from agg a
    left join public.ethos_drivers r on r.source_system = a.s and r.name = a.e
    left join public.driver_ethos_ids l on l.source_system = a.s and l.ethos_id = a.e
    left join public.drivers dr on dr.id = l.driver_id
    left join public.profiles pr on pr.id = l.linked_by
   order by (l.id is null) desc, a.d desc nulls last, coalesce(r.full_name, a.nm);
end
$$;
revoke all on function public.ethos_driver_list() from public, anon;
grant execute on function public.ethos_driver_list() to authenticated;

revoke execute on all functions in schema public from public, anon;
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
