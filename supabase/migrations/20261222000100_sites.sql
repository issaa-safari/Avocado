-- Stage 1B: sites, places and geofences (built 19/12/2026).
--
--  1. client_geofences: one site can have several clients and one client several sites (the old rule
--     "one client per geofence" is removed). Each link says whether the site is the client's gate /
--     yard ('site') or the queue outside it ('queue'), and can override the client's free hours.
--  2. place_geofences: each From/To place can be linked to one or more sites. The old single
--     places.wialon_geofence_id is copied in and kept as it is (job control still reads it).
--  3. site_settings: an optional "Area" label per site (Athi River, Mombasa Port), for lists and
--     reports only. Never used for arrival or waiting time.
--  4. visit_decisions: what a person decided for a truck's visits to a site on a day: the client
--     ("Client to confirm" or "Different site") or "wrong". Kept with who and when.
--  5. client_site_visits: one row per visit, charged to at most one client:
--       geofence_changed  the visit's name is not the geofence's name now (the Wialon id was reused or
--                         renamed): its links and shape may be another place, so it is never charged
--       inside_smaller    the truck was inside a smaller site for (almost) the same time (80%+): that one is used
--       part_of_longer    a short stop inside a bigger site during a longer visit there: the longer visit is used
--       marked_wrong      a person marked it wrong
--       confirmed         a person chose the client
--       not_linked        the site has no client yet (waiting time with the default free hours, as today)
--       job               the truck's job that day (allocation client or the job file's cargo owner)
--                         is one of the site's clients
--       site              no job that day and the site has exactly one client
--       client_to_confirm several possible clients: never guessed, never charged
--       different_site    the truck's job client is not linked to this site: not charged
--     Queue visits are shown apart and never charged here.
--  6. site_overlaps(): pairs of sites a truck was inside at the same time, for the check list.
-- People's changes to links, places, labels and decisions are in the audit log. Nothing is deleted.

-- ===========================================================================
-- 1. Client sites: many-to-many, queue, free hours per site
-- ===========================================================================
alter table public.client_geofences drop constraint client_geofences_wialon_geofence_id_key;
alter table public.client_geofences add constraint client_geofences_client_site_key unique (client_id, wialon_geofence_id);
create index client_geofences_site_idx on public.client_geofences (wialon_geofence_id);
alter table public.client_geofences
  add column role       text not null default 'site' check (role in ('site', 'queue')),
  add column free_hours numeric(5,2) check (free_hours >= 0 and free_hours <= 240);
comment on column public.client_geofences.role is 'site = the client''s gate or yard; queue = the queue outside it (shown apart).';
comment on column public.client_geofences.free_hours is 'Free hours at this site for this client; empty = the client''s free hours.';

-- ===========================================================================
-- 2. Places and their sites
-- ===========================================================================
create table public.place_geofences (
  id                 uuid primary key default gen_random_uuid(),
  place_id           uuid not null references public.places (id) on delete cascade,
  wialon_geofence_id bigint not null,
  created_by         uuid default auth.uid(),
  created_at         timestamptz not null default now(),
  unique (place_id, wialon_geofence_id)
);
create index place_geofences_site_idx on public.place_geofences (wialon_geofence_id);
insert into public.place_geofences (place_id, wialon_geofence_id, created_by, created_at)
select p.id, p.wialon_geofence_id, p.created_by, p.updated_at from public.places p where p.wialon_geofence_id is not null;

-- ===========================================================================
-- 3. Area label per site
-- ===========================================================================
create table public.site_settings (
  wialon_geofence_id bigint primary key,
  area               text check (area is null or length(trim(area)) between 2 and 60),
  updated_by         uuid default auth.uid(),
  updated_at         timestamptz not null default now()
);

-- ===========================================================================
-- 4. Decisions on visits (per truck, site and day)
-- ===========================================================================
create table public.visit_decisions (
  id           uuid primary key default gen_random_uuid(),
  truck_id     uuid not null references public.trucks (id) on delete cascade,
  geofence_id  bigint not null,
  arrived_date date not null,
  decision     text not null check (decision in ('client', 'wrong')),
  client_id    uuid references public.clients (id),
  note         text check (note is null or length(note) <= 300),
  decided_by   uuid default auth.uid(),
  decided_at   timestamptz not null default now(),
  unique (truck_id, geofence_id, arrived_date),
  check ((decision = 'client') = (client_id is not null))
);

-- ===========================================================================
-- Access and audit (people's changes)
-- ===========================================================================
alter table public.place_geofences enable row level security;
alter table public.site_settings enable row level security;
alter table public.visit_decisions enable row level security;
create policy place_geofences_read on public.place_geofences for select to authenticated using ((select app.is_active_user()));
create policy place_geofences_admin on public.place_geofences for all to authenticated
  using ((select app.has_perm('master_data'))) with check ((select app.has_perm('master_data')));
create policy site_settings_read on public.site_settings for select to authenticated using ((select app.is_active_user()));
create policy site_settings_admin on public.site_settings for all to authenticated
  using ((select app.has_perm('master_data'))) with check ((select app.has_perm('master_data')));
create policy visit_decisions_read on public.visit_decisions for select to authenticated using ((select app.is_active_user()));
create policy visit_decisions_admin on public.visit_decisions for all to authenticated
  using ((select app.has_perm('master_data'))) with check ((select app.has_perm('master_data')));
grant select, insert, update, delete on public.place_geofences, public.site_settings, public.visit_decisions to authenticated;
grant all on public.place_geofences, public.site_settings, public.visit_decisions to service_role;
create trigger audit after insert or update or delete on public.place_geofences for each row execute function app.audit();
create trigger audit after insert or update or delete on public.site_settings for each row execute function app.audit();
create trigger audit after insert or update or delete on public.visit_decisions for each row execute function app.audit();

-- ===========================================================================
-- 5. Whose visit was it
-- ===========================================================================
-- Size of a geofence in m² (circle, polygon; a line counts as length x width). Null if the shape is unknown.
create or replace function app.geofence_area_m2(p_shape text, p_radius int, p_points jsonb) returns double precision
language plpgsql immutable set search_path = ''
as $$
declare
  n int; i int; s double precision := 0; len double precision := 0;
  la0 double precision; k double precision;
  x1 double precision; y1 double precision; x2 double precision; y2 double precision;
begin
  if p_shape = 'circle' then
    return case when p_radius > 0 then pi() * p_radius::double precision ^ 2 end;
  end if;
  if p_points is null or jsonb_typeof(p_points) <> 'array' then return null; end if;
  n := jsonb_array_length(p_points);
  if n < 2 then return null; end if;
  la0 := radians((p_points -> 0 ->> 0)::double precision);
  k := 6371000.0;
  for i in 0 .. n - 1 loop
    x1 := radians((p_points -> i ->> 1)::double precision) * cos(la0) * k;
    y1 := radians((p_points -> i ->> 0)::double precision) * k;
    x2 := radians((p_points -> ((i + 1) % n) ->> 1)::double precision) * cos(la0) * k;
    y2 := radians((p_points -> ((i + 1) % n) ->> 0)::double precision) * k;
    s := s + (x1 * y2 - x2 * y1);
    if i < n - 1 then len := len + sqrt((x2 - x1) ^ 2 + (y2 - y1) ^ 2); end if;
  end loop;
  if p_shape = 'line' then return case when p_radius > 0 then len * p_radius end; end if;
  return nullif(abs(s) / 2, 0);
end
$$;

-- The clients of a truck's job on a day: the allocation's client and the cargo owner of its job file.
-- Uses that day's allocation, else the latest earlier one within 3 days (trips lasting several days).
-- Cancelled jobs and removed trucks are left out. Security definer so every reader gets the same answer
-- (job files and Ethos names are not readable by everyone); returns client ids and job files only.
create or replace function app.truck_day_clients(p_truck uuid, p_date date)
returns table (client_id uuid, job_file text, alloc_date date)
language sql stable security definer set search_path = ''
as $$
  with lines as (
    select a.date, a.job_file, j.client_id
      from public.allocation_trucks a
      join public.allocation_jobs j on j.id = a.job_id
      left join public.statuses s on s.id = j.status_id
     where a.truck_id = p_truck and a.status = 'active' and coalesce(s.name, '') <> 'Cancelled'
       and a.date between p_date - 3 and p_date
  ), day as (select max(date) d from lines)
  select distinct x.client_id, x.job_file, x.date
    from (
      select l.date, l.job_file, l.client_id from lines l, day where l.date = day.d and l.client_id is not null
      union all
      select l.date, l.job_file, n.client_id
        from lines l
        cross join day
        join public.ethos_sales_orders o on o.name = l.job_file
        join public.client_ethos_names n
          on n.source_system = o.source_system and n.kind = 'owner' and n.client_id is not null
         and n.ethos_name in (trim(o.customer_name), trim(o.consignee))
       where l.date = day.d
    ) x
   where x.client_id is not null;
$$;

create or replace view public.client_site_visits with (security_invoker = true) as
with v as (
  select v.*, (v.arrived_at at time zone 'Africa/Nairobi')::date as arrived_date,
         g.name is distinct from v.geofence_name as renamed,
         case when g.name = v.geofence_name then app.geofence_area_m2(g.shape, g.radius_m, g.points) end as area
    from public.site_visits v
    left join public.gps_geofences g on g.wialon_id = v.geofence_id
), a as (
  select v.*,
         (select w.geofence_name
            from public.site_visits w
            join public.gps_geofences wg on wg.wialon_id = w.geofence_id
           where w.truck_id = v.truck_id and w.geofence_id <> v.geofence_id and w.geofence_name = wg.name
             and w.arrived_at < v.left_at - interval '5 minutes' and v.arrived_at < w.left_at - interval '5 minutes'
             and v.area is not null and app.geofence_area_m2(wg.shape, wg.radius_m, wg.points) < v.area
             and least(w.left_at, v.left_at) - greatest(w.arrived_at, v.arrived_at) >= 0.8 * (v.left_at - v.arrived_at)
           order by app.geofence_area_m2(wg.shape, wg.radius_m, wg.points) limit 1) as inside_site,
         (select w.geofence_name
            from public.site_visits w
            join public.gps_geofences wg on wg.wialon_id = w.geofence_id
           where w.truck_id = v.truck_id and w.geofence_id <> v.geofence_id and w.geofence_name = wg.name
             and w.arrived_at < v.left_at - interval '5 minutes' and v.arrived_at < w.left_at - interval '5 minutes'
             and v.area is not null and app.geofence_area_m2(wg.shape, wg.radius_m, wg.points) > v.area
             and least(w.left_at, v.left_at) - greatest(w.arrived_at, v.arrived_at) < 0.8 * (w.left_at - w.arrived_at)
           order by w.left_at - w.arrived_at desc limit 1) as within_visit,
         (select coalesce(array_agg(cg.client_id order by cg.client_id), '{}')
            from public.client_geofences cg join public.clients c on c.id = cg.client_id
           where cg.wialon_geofence_id = v.geofence_id and c.merged_into_id is null) as site_clients,
         (select coalesce(bool_and(cg.role = 'queue'), false)
            from public.client_geofences cg join public.clients c on c.id = cg.client_id
           where cg.wialon_geofence_id = v.geofence_id and c.merged_into_id is null) as queue_only,
         (select coalesce(array_agg(distinct t.client_id), '{}') from app.truck_day_clients(v.truck_id, v.arrived_date) t) as job_clients,
         (select array_agg(distinct t.job_file order by t.job_file) filter (where t.job_file is not null)
            from app.truck_day_clients(v.truck_id, v.arrived_date) t) as job_files,
         d.decision, d.client_id as decided_client, d.decided_at, d.decided_by
    from v
    left join public.visit_decisions d
      on d.truck_id = v.truck_id and d.geofence_id = v.geofence_id and d.arrived_date = v.arrived_date
), s as (
  select a.*,
         case
           when a.renamed then 'geofence_changed'
           when a.inside_site is not null then 'inside_smaller'
           when a.within_visit is not null then 'part_of_longer'
           when a.decision = 'wrong' then 'marked_wrong'
           when a.decision = 'client' then 'confirmed'
           when cardinality(a.site_clients) = 0 then 'not_linked'
           when cardinality(array(select unnest(a.site_clients) intersect select unnest(a.job_clients))) = 1 then 'job'
           when cardinality(array(select unnest(a.site_clients) intersect select unnest(a.job_clients))) > 1 then 'client_to_confirm'
           when cardinality(a.job_clients) = 0 and cardinality(a.site_clients) = 1 then 'site'
           when cardinality(a.job_clients) = 0 then 'client_to_confirm'
           else 'different_site'
         end as status
    from a
), c as (
  select s.*,
         case s.status
           when 'confirmed' then s.decided_client
           when 'job' then (select x from unnest(s.site_clients) x intersect select unnest(s.job_clients) limit 1)
           when 'site' then s.site_clients[1]
         end as charged_client
    from s
)
select c.id, c.truck_id, k.plate, k.base_id, c.geofence_id, c.geofence_name, c.site_type,
       c.arrived_at, c.left_at, c.hours, c.ongoing, c.arrived_date,
       cl.id as client_id, cl.name as client_name,
       coalesce(cg.free_hours, cl.free_hours) as free_hours,
       case
         when cl.id is not null and coalesce(cg.role, case when c.queue_only then 'queue' else 'site' end) = 'site'
           then greatest(c.hours - coalesce(cg.free_hours, cl.free_hours), 0)::numeric(7,2)
         else 0::numeric(7,2)
       end as hours_over,
       c.status,
       coalesce(cg.role, case when c.queue_only then 'queue' else 'site' end) as site_role,
       coalesce(c.inside_site, c.within_visit) as inside_site,
       cardinality(c.site_clients) as site_client_count,
       c.job_clients,
       c.job_files,
       c.decided_at,
       c.status in ('job', 'site', 'confirmed', 'not_linked') and coalesce(cg.role, case when c.queue_only then 'queue' else 'site' end) = 'site' as counts_waiting
  from c
  join public.trucks k on k.id = c.truck_id
  left join public.clients cl on cl.id = c.charged_client
  left join public.client_geofences cg on cg.client_id = c.charged_client and cg.wialon_geofence_id = c.geofence_id;
grant select on public.client_site_visits to authenticated, service_role;

-- ===========================================================================
-- 6. Sites a truck was inside at the same time (check list)
-- ===========================================================================
create or replace function public.site_overlaps(p_days int default 60)
returns table (geofence_a bigint, name_a text, area_a double precision, geofence_b bigint, name_b text, area_b double precision,
               visits int, last_seen timestamptz)
language sql stable security invoker set search_path = ''
as $$
  select a.geofence_id, min(a.geofence_name), app.geofence_area_m2(ga.shape, ga.radius_m, ga.points),
         b.geofence_id, min(b.geofence_name), app.geofence_area_m2(gb.shape, gb.radius_m, gb.points),
         count(*)::int, max(greatest(a.arrived_at, b.arrived_at))
    from public.site_visits a
    join public.site_visits b
      on b.truck_id = a.truck_id and a.geofence_id < b.geofence_id
     and a.arrived_at < b.left_at - interval '5 minutes' and b.arrived_at < a.left_at - interval '5 minutes'
    left join public.gps_geofences ga on ga.wialon_id = a.geofence_id
    left join public.gps_geofences gb on gb.wialon_id = b.geofence_id
   where a.arrived_at >= now() - make_interval(days => least(greatest(p_days, 1), 365))
     and a.geofence_name = ga.name and b.geofence_name = gb.name  -- not visits from before a geofence was reused
   group by a.geofence_id, b.geofence_id, ga.shape, ga.radius_m, ga.points, gb.shape, gb.radius_m, gb.points
   order by count(*) desc;
$$;
revoke all on function public.site_overlaps(int) from public, anon;
grant execute on function public.site_overlaps(int) to authenticated, service_role;
grant execute on function app.geofence_area_m2(text, int, jsonb), app.truck_day_clients(uuid, date) to authenticated, service_role;
