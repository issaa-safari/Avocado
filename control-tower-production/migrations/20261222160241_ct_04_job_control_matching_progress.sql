-- 20261219161741 sites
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
-- 20261221095744 allocation_stage2
-- Stage 2: the allocation screen (built 19/12/2026).
--
--  1. allocation_job_sites: the exact sites (geofences) a job goes to; a job can have several.
--     The job's From / To places stay as they are.
--  2. allocation_trucks.job_file_state: when a truck has no Job File, why: 'none_yet' (no Job File yet;
--     payer "Finance to confirm") or 'not_sure' (not sure which file). The truck can still leave.
--     allocation_jobs.client_unknown + instruction_by: "Client not known" needs the route and who gave
--     the instruction. These are flagged to job control the same day (allocation_flags).
--  3. allocation_note_picks: delivery notes / trips staff pick on a truck at allocation (optional).
--     Stage 3 matching is separate and for job control only; it may read these picks.
--  4. The database refuses a Job File of another cargo owner (owner = the client its customer or
--     consignee spelling is mapped to). A file whose owner isn't mapped yet is allowed and flagged.
--     A truck added to a job takes the job's Job File (or its "no file" reason) if all its trucks share one.
--  5. Read functions for the allocation screen: Job File search, owners' open files, notes and trips of a
--     truck's Job File, driver and trailer suggestions. They return names only: no invoices or billing.
--  6. save_allocation_plan(): save_allocations plus the job's sites, client-not-known and Job File, in
--     one transaction. save_allocations itself is unchanged.
-- No Ethos writes. People's changes are in the audit log. Nothing is deleted.

-- ===========================================================================
-- 1. Exact sites of a job
-- ===========================================================================
create table public.allocation_job_sites (
  id                 uuid primary key default gen_random_uuid(),
  job_id             uuid not null references public.allocation_jobs (id) on delete cascade,
  wialon_geofence_id bigint not null,
  created_by         uuid default auth.uid(),
  created_at         timestamptz not null default now(),
  unique (job_id, wialon_geofence_id)
);
create index allocation_job_sites_site_idx on public.allocation_job_sites (wialon_geofence_id);

-- ===========================================================================
-- 2. Why a truck has no Job File; client not known
-- ===========================================================================
alter table public.allocation_trucks
  add column job_file_state text check (job_file_state in ('none_yet', 'not_sure'));
alter table public.allocation_trucks
  add constraint allocation_trucks_file_or_state check (job_file is null or job_file_state is null);
comment on column public.allocation_trucks.job_file_state is
  'No Job File: none_yet = no Job File yet (Finance to confirm the payer); not_sure = not sure which file.';

alter table public.allocation_jobs
  add column client_unknown boolean not null default false,
  add column instruction_by text check (instruction_by is null or length(trim(instruction_by)) between 2 and 120);
alter table public.allocation_jobs
  add constraint allocation_jobs_client_unknown_check
  check (not client_unknown or (instruction_by is not null and from_place_id is not null and to_place_id is not null));
comment on column public.allocation_jobs.client_unknown is 'Client not known: the route and who gave the instruction are required.';

-- ===========================================================================
-- 3. Notes and trips picked at allocation
-- ===========================================================================
create table public.allocation_note_picks (
  id         uuid primary key default gen_random_uuid(),
  line_id    uuid not null references public.allocation_trucks (id) on delete cascade,
  kind       text not null check (kind in ('note', 'trip')),
  ethos_name text not null check (length(trim(ethos_name)) > 0),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  unique (line_id, kind, ethos_name)
);
create index allocation_note_picks_name_idx on public.allocation_note_picks (kind, ethos_name);

-- ===========================================================================
-- Access and audit
-- ===========================================================================
alter table public.allocation_job_sites enable row level security;
alter table public.allocation_note_picks enable row level security;
create policy allocation_job_sites_read on public.allocation_job_sites for select to authenticated
  using (exists (select 1 from public.allocation_jobs j where j.id = job_id and app.can_read_date(j.date)));
create policy allocation_job_sites_write on public.allocation_job_sites for all to authenticated
  using (exists (select 1 from public.allocation_jobs j where j.id = job_id and app.can_write_allocations(j.base_id, j.date)))
  with check (exists (select 1 from public.allocation_jobs j where j.id = job_id and app.can_write_allocations(j.base_id, j.date)));
create policy allocation_note_picks_read on public.allocation_note_picks for select to authenticated
  using (exists (select 1 from public.allocation_trucks t where t.id = line_id and app.can_read_date(t.date)));
create policy allocation_note_picks_write on public.allocation_note_picks for all to authenticated
  using (exists (select 1 from public.allocation_trucks t where t.id = line_id and app.can_write_allocations(t.base_id, t.date)))
  with check (exists (select 1 from public.allocation_trucks t where t.id = line_id and app.can_write_allocations(t.base_id, t.date)));
grant select, insert, update, delete on public.allocation_job_sites, public.allocation_note_picks to authenticated;
grant all on public.allocation_job_sites, public.allocation_note_picks to service_role;
create trigger audit after insert or update or delete on public.allocation_job_sites for each row execute function app.audit();
create trigger audit after insert or update or delete on public.allocation_note_picks for each row execute function app.audit();

-- ===========================================================================
-- 4. Cargo owner of a Job File, and the rule
-- ===========================================================================
-- The clients a Job File belongs to: its customer or consignee spelling mapped as an owner.
create or replace function app.file_owner_clients(p_file text) returns uuid[]
language sql stable security definer set search_path = ''
as $$
  select coalesce(array_agg(distinct n.client_id), '{}')
    from public.ethos_sales_orders o
    join public.client_ethos_names n
      on n.source_system = o.source_system and n.kind = 'owner' and n.client_id is not null
     and n.ethos_name in (trim(o.customer_name), trim(o.consignee))
   where o.name = p_file
$$;

-- A message when a Job File isn't this client's, else null.
create or replace function app.file_owner_problem(p_file text, p_client uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select 'Job File ' || p_file || ' is cargo of ' ||
         (select string_agg(c.name, ' / ' order by c.name) from public.clients c where c.id = any (o.owners)) ||
         ', not ' || (select c.name from public.clients c where c.id = p_client) || '.'
    from (select app.file_owner_clients(p_file) owners) o
   where p_file is not null and p_client is not null
     and cardinality(o.owners) > 0 and not (p_client = any (o.owners))
$$;

create or replace function app.allocation_trucks_job_file() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_client uuid;
  v_msg    text;
  v_files  text[];
  v_states text[];
  v_bare   int;
begin
  -- a truck added to a job takes the job's Job File (or its reason) when all its trucks share one
  if tg_op = 'INSERT' and new.job_file is null and new.job_file_state is null and new.status = 'active' then
    select array_agg(distinct t.job_file) filter (where t.job_file is not null),
           array_agg(distinct t.job_file_state) filter (where t.job_file_state is not null),
           count(*) filter (where t.job_file is null and t.job_file_state is null)
      into v_files, v_states, v_bare
      from public.allocation_trucks t
     where t.job_id = new.job_id and t.status = 'active' and t.id <> new.id;
    if v_bare = 0 and cardinality(v_files) = 1 and v_states is null then
      new.job_file := v_files[1];
    elsif v_bare = 0 and v_files is null and cardinality(v_states) = 1 then
      new.job_file_state := v_states[1];
    end if;
  end if;
  if new.job_file is not null then
    new.job_file_state := null;
  end if;
  -- notes and trips picked on the truck belong to its Job File: another file drops them
  if tg_op = 'UPDATE' and app.job_file_base(new.job_file) is distinct from app.job_file_base(old.job_file) then
    delete from public.allocation_note_picks p where p.line_id = new.id;
  end if;
  if new.job_file is not null and (tg_op = 'INSERT' or new.job_file is distinct from old.job_file) then
    select j.client_id into v_client from public.allocation_jobs j where j.id = new.job_id;
    v_msg := app.file_owner_problem(new.job_file, v_client);
    if v_msg is not null then
      raise exception '%', v_msg using errcode = '23514';
    end if;
  end if;
  return new;
end
$$;
create trigger job_file_rule before insert or update of job_file, job_file_state on public.allocation_trucks
  for each row execute function app.allocation_trucks_job_file();

create or replace function app.allocation_jobs_owner() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare v_msg text;
begin
  if new.client_id is not null and new.client_id is distinct from old.client_id then
    select app.file_owner_problem(t.job_file, new.client_id) into v_msg
      from public.allocation_trucks t
     where t.job_id = new.id and t.status = 'active' and app.file_owner_problem(t.job_file, new.client_id) is not null
     limit 1;
    if v_msg is not null then
      raise exception '% Clear the Job File first.', v_msg using errcode = '23514';
    end if;
  end if;
  if new.client_id is not null then
    new.client_unknown := false;
    new.instruction_by := null;
  end if;
  return new;
end
$$;
create trigger owner_rule before update of client_id on public.allocation_jobs
  for each row execute function app.allocation_jobs_owner();

-- set_job_file: same as 20261220000100, plus a clear message when the file is another owner's.
create or replace function public.set_job_file(p_line uuid, p_job_file text, p_whole_job boolean default false)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  a public.allocation_trucks;
  v_file text := nullif(upper(trim(coalesce(p_job_file, ''))), '');
  v_msg text;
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
  v_msg := app.file_owner_problem(v_file, (select j.client_id from public.allocation_jobs j where j.id = a.job_id));
  if v_msg is not null then
    return jsonb_build_object('ok', false, 'error', v_msg);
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

-- "No Job File yet" / "Not sure which file" (or clear it) on one truck or every truck of its job without a file.
create or replace function public.set_job_file_state(p_line uuid, p_state text, p_whole_job boolean default false)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  a public.allocation_trucks;
  v_state text := nullif(p_state, '');
  r record;
  n int := 0;
begin
  if v_state is not null and v_state not in ('none_yet', 'not_sure') then
    return jsonb_build_object('ok', false, 'error', 'Choose "No Job File yet" or "Not sure which file".');
  end if;
  select * into a from public.allocation_trucks t where t.id = p_line and t.status = 'active';
  if a.id is null then
    return jsonb_build_object('ok', false, 'error', 'This truck is no longer on the job. Reload the page.');
  end if;
  if not (app.can_write_allocations(a.base_id, a.date) or app.has_perm('job_control')) then
    return jsonb_build_object('ok', false, 'error', 'You can''t change allocations for this base on this date.');
  end if;
  for r in
    select t.id, t.job_file, t.job_file_state, k.plate from public.allocation_trucks t join public.trucks k on k.id = t.truck_id
     where t.status = 'active' and (t.id = p_line or (p_whole_job and t.job_id = a.job_id and t.job_file is null))
       and (t.job_file is not null or t.job_file_state is distinct from v_state)
  loop
    update public.allocation_trucks t set job_file = null, job_file_state = v_state, updated_at = now() where t.id = r.id;
    insert into public.allocation_changes (date, base_id, job_id, allocation_truck_id, kind, detail)
    values (a.date, a.base_id, a.job_id, r.id, 'job_file_changed',
            r.plate || ': Job File ' || coalesce(r.job_file, 'none') || ' → ' ||
            case v_state when 'none_yet' then 'no Job File yet' when 'not_sure' then 'not sure which file' else 'none' end);
    n := n + 1;
  end loop;
  return jsonb_build_object('ok', true, 'changed', n);
end
$$;
revoke all on function public.set_job_file_state(uuid, text, boolean) from public, anon;
grant execute on function public.set_job_file_state(uuid, text, boolean) to authenticated;

-- ===========================================================================
-- 5. Read functions for the allocation screen
-- ===========================================================================
create or replace function app.require_job_file_reader() returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not (app.has_perm('allocation.edit') or app.has_perm('job_control')) then
    raise exception 'You can''t choose Job Files.' using errcode = '42501';
  end if;
end
$$;

-- Open Job Files (newest version of each), by cargo owner or by any text: Job File, owner, payer,
-- consignee, BL, container, description, location. Files used on allocations in the last 30 days first.
create or replace function public.job_file_find(p_q text default '', p_client uuid default null)
returns table (name text, payer text, consignee text, owner_ids uuid[], owner_names text, bl_number text,
               containers text, description text, job_location text, created date, used_days int)
language plpgsql stable security definer set search_path = ''
as $$
declare
  q text := lower(trim(coalesce(p_q, '')));
  v_today date := (now() at time zone 'Africa/Nairobi')::date;
begin
  perform app.require_job_file_reader();
  return query
  with open as (
    select o.*, app.file_owner_clients(o.name) owners,
           (select string_agg(distinct i.container_no, ', ') from public.ethos_so_items i
             where i.so_name = o.name and nullif(trim(i.container_no), '') is not null) conts
      from public.ethos_sales_orders o
     where o.docstatus = 1 and coalesce(o.status, '') not in ('Completed', 'Closed', 'Cancelled')
       and app.job_file_current(o.name) = o.name
  )
  select o.name, o.customer_name, o.consignee, o.owners,
         (select string_agg(c.name, ' / ' order by c.name) from public.clients c where c.id = any (o.owners)),
         o.bl_number, o.conts, left(o.description, 160), o.job_location,
         (o.created_at at time zone 'Africa/Nairobi')::date,
         (select count(distinct t.date)::int from public.allocation_trucks t
           where app.job_file_base(t.job_file) = app.job_file_base(o.name) and t.date >= v_today - 30)
    from open o
   where (p_client is null or p_client = any (o.owners))
     and (q = '' or lower(o.name) like '%' || q || '%'
          or lower(coalesce(o.customer_name, '')) like '%' || q || '%'
          or lower(coalesce(o.consignee, '')) like '%' || q || '%'
          or lower(coalesce(o.bl_number, '')) like '%' || q || '%'
          or lower(coalesce(o.job_location, '')) like '%' || q || '%'
          or lower(coalesce(o.description, '')) like '%' || q || '%'
          or lower(coalesce(o.conts, '')) like '%' || q || '%'
          or exists (select 1 from public.clients c where c.id = any (o.owners) and lower(c.name) like '%' || q || '%'))
   order by 11 desc, o.created_at desc nulls last
   limit 30;
end
$$;
revoke all on function public.job_file_find(text, uuid) from public, anon;
grant execute on function public.job_file_find(text, uuid) to authenticated;

-- How many open Job Files each cargo owner has (for "Whose cargo?").
create or replace function public.owner_open_files() returns table (client_id uuid, open_files int)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_job_file_reader();
  return query
  select x.c, count(*)::int
    from public.ethos_sales_orders o
    cross join lateral unnest(app.file_owner_clients(o.name)) x(c)
   where o.docstatus = 1 and coalesce(o.status, '') not in ('Completed', 'Closed', 'Cancelled')
     and app.job_file_current(o.name) = o.name
   group by x.c;
end
$$;
revoke all on function public.owner_open_files() from public, anon;
grant execute on function public.owner_open_files() to authenticated;

-- Delivery notes and trips on a truck's Job File: this truck's first. Cancelled, finished and already
-- linked ones are hidden unless p_all, and then say why. Names, dates, slips and a plain status only.
create or replace function public.line_note_options(p_line uuid, p_all boolean default false)
returns table (kind text, name text, plate text, this_truck boolean, day date, slip text, status text,
               hidden_reason text, picked boolean)
language plpgsql stable security definer set search_path = ''
as $$
declare a public.allocation_trucks;
begin
  select * into a from public.allocation_trucks t where t.id = p_line;
  if a.id is null or not app.can_read_date(a.date) then
    raise exception 'You can''t see this allocation.' using errcode = '42501';
  end if;
  if a.job_file is null then return; end if;
  return query
  with items as (
    select 'note'::text k, n.name nm, n.plate pl, n.truck_id tr, n.posting_date d, n.slip_refs sl, n.docstatus ds, n.status st
      from public.ethos_delivery_notes n where app.job_file_base(n.so_name) = app.job_file_base(a.job_file)
    union all
    select 'trip', t.name, t.plate, t.truck_id, (t.departure_time at time zone 'Africa/Nairobi')::date, t.slip_ref, t.docstatus, t.status
      from public.ethos_delivery_trips t where app.job_file_base(t.so_name) = app.job_file_base(a.job_file)
  ), x as (
    select i.*, exists (select 1 from public.allocation_note_picks p where p.line_id = a.id and p.kind = i.k and p.ethos_name = i.nm) mine,
           (select k2.plate || ' ' || to_char(t2.date, 'DD/MM')
              from public.allocation_note_picks p join public.allocation_trucks t2 on t2.id = p.line_id
              join public.trucks k2 on k2.id = t2.truck_id
             where p.kind = i.k and p.ethos_name = i.nm and p.line_id <> a.id and t2.status = 'active' limit 1) other
      from items i
  )
  select x.k, x.nm, x.pl, x.tr = a.truck_id, x.d, x.sl,
         case when x.ds = 2 then 'Cancelled' when x.ds = 0 then 'Draft' else 'Submitted' end,
         case when x.ds = 2 then 'Cancelled in Ethos'
              when x.other is not null then 'Already on ' || x.other
              when x.st in ('Completed', 'Closed') then 'Finished'
         end,
         x.mine
    from x
   where p_all or x.mine or not (x.ds = 2 or x.other is not null or x.st in ('Completed', 'Closed'))
   order by (x.tr = a.truck_id) desc nulls last, x.d desc nulls last, x.nm;
end
$$;
revoke all on function public.line_note_options(uuid, boolean) from public, anon;
grant execute on function public.line_note_options(uuid, boolean) to authenticated;

create or replace function public.set_note_pick(p_line uuid, p_kind text, p_name text, p_on boolean)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  a public.allocation_trucks;
  v_ok boolean;
  v_other text;
begin
  select * into a from public.allocation_trucks t where t.id = p_line and t.status = 'active';
  if a.id is null then
    return jsonb_build_object('ok', false, 'error', 'This truck is no longer on the job. Reload the page.');
  end if;
  if not app.can_write_allocations(a.base_id, a.date) then
    return jsonb_build_object('ok', false, 'error', 'You can''t change allocations for this base on this date.');
  end if;
  if not p_on then
    delete from public.allocation_note_picks p where p.line_id = a.id and p.kind = p_kind and p.ethos_name = p_name;
    return jsonb_build_object('ok', true);
  end if;
  if p_kind = 'note' then
    select true into v_ok from public.ethos_delivery_notes n
     where n.name = p_name and n.docstatus < 2 and app.job_file_base(n.so_name) = app.job_file_base(a.job_file);
  elsif p_kind = 'trip' then
    select true into v_ok from public.ethos_delivery_trips t
     where t.name = p_name and t.docstatus < 2 and app.job_file_base(t.so_name) = app.job_file_base(a.job_file);
  end if;
  if v_ok is null then
    return jsonb_build_object('ok', false, 'error', p_name || ' is not an active note or trip of this truck''s Job File.');
  end if;
  select k.plate || ' ' || to_char(t.date, 'DD/MM') into v_other
    from public.allocation_note_picks p join public.allocation_trucks t on t.id = p.line_id join public.trucks k on k.id = t.truck_id
   where p.kind = p_kind and p.ethos_name = p_name and p.line_id <> a.id and t.status = 'active' limit 1;
  if v_other is not null then
    return jsonb_build_object('ok', false, 'error', p_name || ' is already on ' || v_other || '.');
  end if;
  insert into public.allocation_note_picks (line_id, kind, ethos_name) values (a.id, p_kind, p_name)
  on conflict do nothing;
  return jsonb_build_object('ok', true);
end
$$;
revoke all on function public.set_note_pick(uuid, text, text, boolean) from public, anon;
grant execute on function public.set_note_pick(uuid, text, text, boolean) to authenticated;

-- Driver and trailer for trucks: the usual ones, else those of the truck's latest Ethos trip
-- (through the Ethos driver / trailer links). Staff confirm on screen.
create or replace function public.truck_crew_suggestions(p_trucks uuid[])
returns table (truck_id uuid, driver_id uuid, driver_from text, trailer_id uuid, trailer_from text, trip_name text, trip_date date)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_job_file_reader();
  return query
  select k.id,
         coalesce(k.usual_driver_id, e.drv),
         case when k.usual_driver_id is not null then 'usual' when e.drv is not null then 'ethos' end,
         coalesce(k.usual_trailer_id, e.trl),
         case when k.usual_trailer_id is not null then 'usual' when e.trl is not null then 'ethos' end,
         e.nm, e.d
    from public.trucks k
    left join lateral (
      select t.name nm, (t.departure_time at time zone 'Africa/Nairobi')::date d,
             (select l.driver_id from public.driver_ethos_ids l where l.source_system = t.source_system and l.ethos_id = t.driver) drv,
             (select l.trailer_id from public.trailer_ethos_ids l where l.source_system = t.source_system and l.ethos_id = trim(t.trailer)) trl
        from public.ethos_delivery_trips t
       where t.truck_id = k.id and t.docstatus < 2
       order by t.departure_time desc nulls last
       limit 1
    ) e on true
   where k.id = any (p_trucks);
end
$$;
revoke all on function public.truck_crew_suggestions(uuid[]) from public, anon;
grant execute on function public.truck_crew_suggestions(uuid[]) to authenticated;

-- "Save as usual": a driver / trailer staff confirmed becomes the truck's usual one, only where the
-- truck has none saved yet (master data changes an existing usual one).
create or replace function public.set_usual_crew(p_truck uuid, p_driver uuid, p_trailer uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_set text[] := '{}';
begin
  if not app.has_perm('allocation.edit') then
    raise exception 'You can''t change allocations.' using errcode = '42501';
  end if;
  if p_driver is not null then
    update public.trucks k set usual_driver_id = p_driver
     where k.id = p_truck and k.usual_driver_id is null
       and exists (select 1 from public.drivers d where d.id = p_driver and d.active);
    if found then v_set := array_append(v_set, 'driver'); end if;
  end if;
  if p_trailer is not null then
    update public.trucks k set usual_trailer_id = p_trailer
     where k.id = p_truck and k.usual_trailer_id is null
       and exists (select 1 from public.trailers t where t.id = p_trailer and t.active);
    if found then v_set := array_append(v_set, 'trailer'); end if;
  end if;
  return jsonb_build_object('ok', true, 'set', to_jsonb(v_set));
end
$$;
revoke all on function public.set_usual_crew(uuid, uuid, uuid) from public, anon;
grant execute on function public.set_usual_crew(uuid, uuid, uuid) to authenticated;

-- ===========================================================================
-- 6. Save an allocation with the jobs' Stage 2 details, in one transaction
-- ===========================================================================
-- p = the save_allocations payload; each job may carry "details":
--   { "client_unknown": bool, "instruction_by": text, "site_ids": [geofence ids],
--     "job_file": text | null, "job_file_state": "none_yet" | "not_sure" | null }
--   job_file: a file goes on every truck of the job; null clears them; left out = trucks keep theirs.
--   job_file_state: why there is no file (trucks without one); null clears it.
-- A job without "details" is saved exactly as before. When a job's client changes, Job Files of
-- another owner are cleared first (the screen warns before).
create or replace function public.save_allocation_plan(p jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  r       jsonb;
  j       jsonb;
  d       jsonb;
  i       int := 0;
  v_job   uuid;
  v_file  text;
  v_state text;
  v_msg   text;
  v_new   uuid;
  x       record;
begin
  -- a changed client: clear the files that are not its cargo (logged)
  for j in select * from jsonb_array_elements(coalesce(p -> 'jobs', '[]'::jsonb)) loop
    v_job := nullif(j ->> 'id', '')::uuid;
    v_new := nullif(j ->> 'client_id', '')::uuid;
    if v_job is not null and not coalesce((j ->> 'removed')::boolean, false) and v_new is not null then
      for x in
        select t.id, t.job_file, t.date, t.base_id, k.plate from public.allocation_trucks t
          join public.allocation_jobs a on a.id = t.job_id join public.trucks k on k.id = t.truck_id
         where t.job_id = v_job and t.status = 'active' and a.client_id is distinct from v_new
           and app.can_write_allocations(t.base_id, t.date)
           and app.file_owner_problem(t.job_file, v_new) is not null
      loop
        update public.allocation_trucks t set job_file = null where t.id = x.id;
        insert into public.allocation_changes (date, base_id, job_id, allocation_truck_id, kind, detail)
        values (x.date, x.base_id, v_job, x.id, 'job_file_changed', x.plate || ': Job File ' || x.job_file || ' → none (client changed)');
      end loop;
    end if;
  end loop;

  r := public.save_allocations(p);
  if not coalesce((r ->> 'ok')::boolean, false) then
    return r;
  end if;

  for j in select * from jsonb_array_elements(coalesce(p -> 'jobs', '[]'::jsonb)) loop
    i := i + 1;
    d := j -> 'details';
    v_job := (r -> 'job_ids' ->> (i - 1))::uuid;
    continue when d is null or v_job is null or coalesce((j ->> 'removed')::boolean, false);

    -- client not known
    if coalesce((d ->> 'client_unknown')::boolean, false) and nullif(j ->> 'client_id', '') is null then
      if length(trim(coalesce(d ->> 'instruction_by', ''))) < 2 then
        raise exception 'Client not known: say who gave the instruction.' using errcode = '23514';
      end if;
      update public.allocation_jobs a set client_unknown = true, instruction_by = trim(d ->> 'instruction_by') where a.id = v_job;
    else
      update public.allocation_jobs a set client_unknown = false, instruction_by = null
       where a.id = v_job and (a.client_unknown or a.instruction_by is not null);
    end if;

    -- exact sites
    if d ? 'site_ids' then
      delete from public.allocation_job_sites s
       where s.job_id = v_job
         and s.wialon_geofence_id not in (select (e #>> '{}')::bigint from jsonb_array_elements(d -> 'site_ids') e);
      insert into public.allocation_job_sites (job_id, wialon_geofence_id)
      select v_job, (e #>> '{}')::bigint from jsonb_array_elements(d -> 'site_ids') e
      on conflict do nothing;
    end if;

    -- Job File for every truck of the job, or why there is none
    v_file := nullif(upper(trim(coalesce(d ->> 'job_file', ''))), '');
    v_state := nullif(d ->> 'job_file_state', '');
    if v_file is not null then
      v_file := coalesce(app.job_file_current(v_file), v_file);
      if not exists (select 1 from public.ethos_sales_orders o where o.name = v_file and o.docstatus = 1) then
        raise exception 'Job File % was not found in Ethos.', v_file using errcode = '23514';
      end if;
      v_msg := app.file_owner_problem(v_file, (select a.client_id from public.allocation_jobs a where a.id = v_job));
      if v_msg is not null then
        raise exception '%', v_msg using errcode = '23514';
      end if;
      for x in
        select t.id, t.job_file, t.date, t.base_id, k.plate from public.allocation_trucks t join public.trucks k on k.id = t.truck_id
         where t.job_id = v_job and t.status = 'active' and t.job_file is distinct from v_file
      loop
        update public.allocation_trucks t set job_file = v_file where t.id = x.id;
        insert into public.allocation_changes (date, base_id, job_id, allocation_truck_id, kind, detail)
        values (x.date, x.base_id, v_job, x.id, 'job_file_changed',
                x.plate || ': Job File ' || coalesce(x.job_file, 'none') || ' → ' || v_file);
      end loop;
    else
      -- "job_file": null clears the job's files (logged); a job of mixed files leaves the key out
      if d ? 'job_file' then
        for x in
          select t.id, t.job_file, t.date, t.base_id, k.plate from public.allocation_trucks t join public.trucks k on k.id = t.truck_id
           where t.job_id = v_job and t.status = 'active' and t.job_file is not null
        loop
          update public.allocation_trucks t set job_file = null where t.id = x.id;
          insert into public.allocation_changes (date, base_id, job_id, allocation_truck_id, kind, detail)
          values (x.date, x.base_id, v_job, x.id, 'job_file_changed', x.plate || ': Job File ' || x.job_file || ' → none');
        end loop;
      end if;
      if v_state in ('none_yet', 'not_sure') then
        update public.allocation_trucks t set job_file_state = v_state
         where t.job_id = v_job and t.status = 'active' and t.job_file is null and t.job_file_state is distinct from v_state;
      elsif d ? 'job_file_state' then
        update public.allocation_trucks t set job_file_state = null
         where t.job_id = v_job and t.status = 'active' and t.job_file_state is not null;
      end if;
    end if;
  end loop;
  return r;
end
$$;
revoke all on function public.save_allocation_plan(jsonb) from public, anon;
grant execute on function public.save_allocation_plan(jsonb) to authenticated;

-- ===========================================================================
-- 7. Same-day flags for job control
-- ===========================================================================
create or replace function public.allocation_flags(p_from date, p_to date)
returns table (date date, base_id text, slot text, job_id uuid, line_id uuid, plate text, client_name text,
               flag text, detail text, instruction_by text, from_place text, to_place text, job_file text)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not app.has_perm('job_control') then
    raise exception 'Only job control can see these flags.' using errcode = '42501';
  end if;
  return query
  select t.date, t.base_id, t.slot, j.id, t.id, k.plate, c.name,
         case when j.client_unknown and j.client_id is null then 'client_unknown'
              when t.job_file_state = 'none_yet' then 'none_yet'
              when t.job_file_state = 'not_sure' then 'not_sure'
              else 'owner_not_mapped' end,
         case when j.client_unknown and j.client_id is null then 'Client not known'
              when t.job_file_state = 'none_yet' then 'No Job File yet: Finance to confirm the payer'
              when t.job_file_state = 'not_sure' then 'Not sure which Job File'
              else 'Job File owner not mapped to a client' end,
         j.instruction_by, pf.name, pt.name, t.job_file
    from public.allocation_trucks t
    join public.allocation_jobs j on j.id = t.job_id
    join public.trucks k on k.id = t.truck_id
    left join public.clients c on c.id = j.client_id
    left join public.places pf on pf.id = j.from_place_id
    left join public.places pt on pt.id = j.to_place_id
    left join public.statuses s on s.id = j.status_id
   where t.status = 'active' and t.date between p_from and p_to and coalesce(s.name, '') <> 'Cancelled'
     and ((j.client_unknown and j.client_id is null) or t.job_file_state is not null
          or (t.job_file is not null and cardinality(app.file_owner_clients(t.job_file)) = 0))
   order by t.date desc, t.base_id, k.plate;
end
$$;
revoke all on function public.allocation_flags(date, date) from public, anon;
grant execute on function public.allocation_flags(date, date) to authenticated;

grant execute on function app.file_owner_clients(text), app.file_owner_problem(text, uuid), app.require_job_file_reader()
  to authenticated, service_role;

-- 20261221104323 truck_progress
-- Stage 2B: truck progress (built 21/12/2026).
--
--  1. Steps: Allocated → Loading → On Way → Arrived → Offloaded → On Way Back → Back in Yard (new status).
--     statuses.step names the step of each status; statuses.problem marks Waiting Fuel, In Yard - Repair,
--     Breakdown and Standby, which are now a "problem" flag on the truck that keeps its step.
--     A truck's step is still its status (allocation_trucks.truck_status_id, or its job's status).
--  2. truck_steps: each step with its time, who set it (a person or GPS), the site, and a reason when a
--     person corrects one. Corrections never delete: a step that is undone is kept with voided_at.
--     Only people's rows go in the audit log (GPS rows do not).
--  3. allocation_trucks: step_at, problem_status_id, finished_at / finished_how, moved_to_line.
--     Back in Yard finishes the truck. Existing trucks with a problem status get it copied to the flag.
--  4. GPS (apply_gps_steps, called at the end of each gps-sync run): only moves a truck forward, never
--     before a person's last step. A visit counts only after 10 minutes inside.
--        inside the loading site (From place's sites, else any loading site) → Loading; leaves → On Way
--        inside one of the job's exact sites (else the To place's sites, else the client's only visited
--          site) → Arrived; leaves → Offloaded (if not tapped, marked "GPS: left the client") and On Way Back
--        inside a yard after Offloaded / On Way Back → Back in Yard
--     GPS changes to allocation_trucks / allocation_jobs are not in the audit log (people's changes still are).
--  5. The job's status follows its least-advanced truck; Completed when every truck is finished.
--     set_job_status: a step moves each truck forward to it (never back); a problem goes on every truck.
--  6. Still out: a truck that left (Loading or later) and is not back stays on its job and Job File.
--     Putting it on a later allocation asks: Back in yard, or Move to this job (logged).
--     Only trucks allocated from the day this migration runs (app.progress_settings) are tracked.
--  7. truck_progress(date, base): steps, times, hints ("Stopped at X (not on this job)", "Stopped 45 min
--     at … (no site)", "Waiting outside"), queue time and time inside the client's site.

-- ===========================================================================
-- 1. Statuses: steps and problems
-- ===========================================================================
alter table public.statuses
  add column step    text unique check (step in ('allocated', 'loading', 'on_way', 'arrived', 'offloaded', 'on_way_back', 'back_in_yard')),
  add column problem boolean not null default false;
comment on column public.statuses.step is 'The truck progress step this status stands for (Stage 2B).';
comment on column public.statuses.problem is 'A problem (fuel, repair, breakdown, standby): a flag on the truck that keeps its step.';

update public.statuses s set sort_order = s.sort_order + 1
 where s.sort_order >= 7
   and not exists (select 1 from public.statuses b where app.normalize_name(b.name) = app.normalize_name('Back in Yard'));
insert into public.statuses (name, sort_order)
select 'Back in Yard', 7
 where not exists (select 1 from public.statuses b where app.normalize_name(b.name) = app.normalize_name('Back in Yard'));

update public.statuses s set step = x.step
  from (values ('Allocated', 'allocated'), ('Loading', 'loading'), ('On Way', 'on_way'), ('Arrived', 'arrived'),
               ('Offloaded', 'offloaded'), ('On Way Back', 'on_way_back'), ('Back in Yard', 'back_in_yard')) x(name, step)
 where app.normalize_name(s.name) = app.normalize_name(x.name) and s.merged_into_id is null;
update public.statuses s set problem = true
 where app.normalize_name(s.name) in (app.normalize_name('Waiting Fuel'), app.normalize_name('In Yard - Repair'),
                                      app.normalize_name('Breakdown'), app.normalize_name('Standby'));

create or replace function app.step_rank(p_step text) returns int
language sql immutable set search_path = ''
as $$
  select case p_step when 'allocated' then 1 when 'loading' then 2 when 'on_way' then 3 when 'arrived' then 4
                     when 'offloaded' then 5 when 'on_way_back' then 6 when 'back_in_yard' then 7 end
$$;

create or replace function app.step_label(p_step text) returns text
language sql immutable set search_path = ''
as $$
  select case p_step when 'allocated' then 'Allocated' when 'loading' then 'Loading' when 'on_way' then 'On Way'
                     when 'arrived' then 'Arrived' when 'offloaded' then 'Offloaded' when 'on_way_back' then 'On Way Back'
                     when 'back_in_yard' then 'Back in Yard' end
$$;

-- ===========================================================================
-- 2. Settings: tracking starts today (older trucks are never "still out")
-- ===========================================================================
create table app.progress_settings (
  id          int primary key default 1 check (id = 1),
  started_on  date not null,
  min_minutes int not null default 10 check (min_minutes between 1 and 120)
);
alter table app.progress_settings enable row level security;
insert into app.progress_settings (started_on) values (app.today());

create or replace function app.tracking_start() returns date
language sql stable security definer set search_path = ''
as $$ select coalesce((select s.started_on from app.progress_settings s where s.id = 1), app.today()) $$;

create or replace function app.min_inside() returns interval
language sql stable security definer set search_path = ''
as $$ select make_interval(mins => coalesce((select s.min_minutes from app.progress_settings s where s.id = 1), 10)) $$;

-- ===========================================================================
-- 3. Truck lines: progress columns
-- ===========================================================================
alter table public.allocation_trucks
  add column step_at           timestamptz,
  add column problem_status_id uuid references public.statuses (id),
  add column problem_at        timestamptz,
  add column finished_at       timestamptz,
  add column finished_how      text check (finished_how in ('yard', 'moved', 'job_completed')),
  add column moved_to_line     uuid references public.allocation_trucks (id) on delete set null;
alter table public.allocation_trucks add constraint allocation_trucks_finished_check
  check ((finished_at is null) = (finished_how is null));
comment on column public.allocation_trucks.step_at is 'When the truck reached its current step (Stage 2B).';
comment on column public.allocation_trucks.problem_status_id is 'A problem (Waiting Fuel, Repair, Breakdown, Standby) that keeps the step.';
comment on column public.allocation_trucks.finished_at is 'Back in yard, moved to a later job, or its job completed. Null = still on this job.';
create index allocation_trucks_open_idx on public.allocation_trucks (truck_id, date) where finished_at is null and status = 'active';

-- existing trucks with a problem status: copy it to the flag (their status is kept as it is)
update public.allocation_trucks a set problem_status_id = a.truck_status_id
  from public.statuses s
 where s.id = a.truck_status_id and s.problem and a.problem_status_id is null;

-- GPS changes to truck lines and jobs are not people's changes: keep them out of the audit log
drop trigger audit on public.allocation_trucks;
create trigger audit after insert or update or delete on public.allocation_trucks for each row
  when (current_setting('app.gps_steps', true) is distinct from 'on') execute function app.audit();
drop trigger audit on public.allocation_jobs;
create trigger audit after insert or update or delete on public.allocation_jobs for each row
  when (current_setting('app.gps_steps', true) is distinct from 'on') execute function app.audit();

-- ===========================================================================
-- 4. Step history
-- ===========================================================================
create table public.truck_steps (
  id          uuid primary key default gen_random_uuid(),
  line_id     uuid not null references public.allocation_trucks (id) on delete cascade,
  truck_id    uuid not null references public.trucks (id),
  date        date not null,
  base_id     text not null references public.bases (id),
  kind        text not null default 'step' check (kind in ('step', 'problem', 'problem_cleared', 'moved', 'carried', 'finished')),
  step        text check (step in ('allocated', 'loading', 'on_way', 'arrived', 'offloaded', 'on_way_back', 'back_in_yard')),
  at          timestamptz not null,
  source      text not null check (source in ('staff', 'gps')),
  set_by      uuid default auth.uid(),
  by_name     text,
  geofence_id bigint,
  site_name   text,
  note        text,
  reason      text,
  voided_at   timestamptz,
  voided_by   uuid,
  created_at  timestamptz not null default now(),
  check (kind <> 'step' or step is not null)
);
create index truck_steps_line_idx on public.truck_steps (line_id, at);
create index truck_steps_day_idx on public.truck_steps (date, base_id);
comment on table public.truck_steps is 'Truck progress steps (Stage 2B). Only people''s rows are in the audit log.';

alter table public.truck_steps enable row level security;
create policy truck_steps_read on public.truck_steps for select to authenticated
  using ((select app.can_read_date(date)));
-- written only by the step functions below
grant select on public.truck_steps to authenticated;
grant all on public.truck_steps to service_role;
create trigger audit after insert or update on public.truck_steps for each row
  when (new.source = 'staff') execute function app.audit();
create trigger audit_delete after delete on public.truck_steps for each row
  when (old.source = 'staff') execute function app.audit();

-- ===========================================================================
-- 5. A line's step, setting a step, the job following its trucks
-- ===========================================================================
-- The step of a truck line: its own status, else its job's; a problem status = the job's step, else Allocated.
create or replace function app.line_step(p_line uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select coalesce(s.step, case when s.name = 'Completed' then 'back_in_yard' end, js.step,
                  case when js.name = 'Completed' then 'back_in_yard' end, 'allocated')
    from public.allocation_trucks a
    join public.allocation_jobs j on j.id = a.job_id
    left join public.statuses s on s.id = coalesce(a.truck_status_id, j.status_id)
    left join public.statuses js on js.id = j.status_id
   where a.id = p_line
$$;

-- The job's status follows its least-advanced unfinished truck; Completed when all are finished.
create or replace function app.sync_job_status(p_job uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  j        public.allocation_jobs;
  v_cur    public.statuses;
  v_min    int;
  v_n      int;
  v_open   int;
  v_target uuid;
begin
  select * into j from public.allocation_jobs where id = p_job;
  select * into v_cur from public.statuses where id = j.status_id;
  if j.id is null or v_cur.name in ('Cancelled', 'Completed', 'Replaced') then
    return;
  end if;
  select count(*), count(*) filter (where a.finished_at is null),
         min(app.step_rank(app.line_step(a.id))) filter (where a.finished_at is null)
    into v_n, v_open, v_min
    from public.allocation_trucks a where a.job_id = p_job and a.status = 'active';
  if v_n = 0 then
    return;
  end if;
  if v_open = 0 then
    select s.id into v_target from public.statuses s where s.name = 'Completed' and s.active;
  else
    select s.id into v_target from public.statuses s where app.step_rank(s.step) = v_min;
  end if;
  if v_target is null or v_target = j.status_id then
    return;
  end if;
  -- trucks following the job keep the status they have now
  update public.allocation_trucks a set truck_status_id = j.status_id
   where a.job_id = p_job and a.status = 'active' and a.truck_status_id is null;
  update public.allocation_jobs set status_id = v_target where id = p_job;
end
$$;

-- Record a step and make it the truck's status. A step at or before the current one (a correction)
-- keeps the old rows with voided_at. Back in Yard finishes the truck.
create or replace function app.put_step(p_line uuid, p_step text, p_at timestamptz, p_source text,
                                        p_geofence bigint default null, p_site text default null,
                                        p_note text default null, p_reason text default null) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  a      public.allocation_trucks;
  v_cur  int;
  v_new  int := app.step_rank(p_step);
  v_stat uuid;
begin
  select * into a from public.allocation_trucks where id = p_line for update;
  select s.id into v_stat from public.statuses s where s.step = p_step;
  if a.id is null or v_new is null or v_stat is null then
    raise exception 'Unknown truck line or step.';
  end if;
  v_cur := app.step_rank(app.line_step(p_line));
  if v_new <= v_cur then
    update public.truck_steps t set voided_at = now(), voided_by = auth.uid()
     where t.line_id = p_line and t.kind = 'step' and t.voided_at is null and app.step_rank(t.step) >= v_new;
  end if;
  insert into public.truck_steps (line_id, truck_id, date, base_id, kind, step, at, source, set_by, by_name,
                                  geofence_id, site_name, note, reason)
  values (a.id, a.truck_id, a.date, a.base_id, 'step', p_step, p_at, p_source,
          case when p_source = 'staff' then auth.uid() end,
          case when p_source = 'staff' then (select p.full_name from public.profiles p where p.id = auth.uid()) end,
          p_geofence, p_site, p_note, nullif(trim(coalesce(p_reason, '')), ''));
  update public.allocation_trucks t
     set truck_status_id = v_stat,
         step_at = p_at,
         finished_at = case when p_step = 'back_in_yard' then p_at end,
         finished_how = case when p_step = 'back_in_yard' then 'yard' end,
         moved_to_line = case when p_step = 'back_in_yard' then t.moved_to_line end
   where t.id = p_line;
  perform app.sync_job_status(a.job_id);
end
$$;
revoke all on function app.put_step(uuid, text, timestamptz, text, bigint, text, text, text) from public, anon, authenticated;

-- Who may move a truck's steps: allocation editors for the base, on the line's day or today
-- (a truck still out from an earlier day is moved on from today's screen).
create or replace function app.can_move_line(p_base text, p_date date) returns boolean
language sql stable security definer set search_path = ''
as $$ select app.can_write_allocations(p_base, p_date) or app.can_write_allocations(p_base, app.today()) $$;

-- One tap: the truck's next step (or any step; going back or re-timing a step needs a reason).
create or replace function public.set_truck_step(p_line uuid, p_step text, p_at timestamptz default null,
                                                 p_reason text default null) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  a     public.allocation_trucks;
  j     public.allocation_jobs;
  v_at  timestamptz := coalesce(p_at, now());
  v_cur text;
begin
  select * into a from public.allocation_trucks t where t.id = p_line;
  select * into j from public.allocation_jobs x where x.id = a.job_id;
  if a.id is null or not app.can_move_line(a.base_id, a.date) then
    return jsonb_build_object('ok', false, 'error', 'You can''t change this truck.');
  end if;
  if a.status <> 'active' then
    return jsonb_build_object('ok', false, 'error', 'This truck is no longer on the job. Reload the page.');
  end if;
  if a.finished_how = 'moved' then
    return jsonb_build_object('ok', false, 'error', 'This truck moved to a later job. Change it there.');
  end if;
  if exists (select 1 from public.statuses s where s.id = j.status_id and s.name = 'Cancelled') then
    return jsonb_build_object('ok', false, 'error', 'This job was cancelled.');
  end if;
  if app.step_rank(p_step) is null then
    return jsonb_build_object('ok', false, 'error', 'Choose a step from the list.');
  end if;
  if v_at > now() + interval '5 minutes' then
    return jsonb_build_object('ok', false, 'error', 'That time is in the future.');
  end if;
  if v_at < (a.date::timestamp at time zone 'Africa/Nairobi') - interval '1 day' then
    return jsonb_build_object('ok', false, 'error', 'That time is before the truck''s allocation day.');
  end if;
  v_cur := app.line_step(p_line);
  if app.step_rank(p_step) <= app.step_rank(v_cur) and length(trim(coalesce(p_reason, ''))) < 3 then
    return jsonb_build_object('ok', false, 'error', 'The truck is already at ' || app.step_label(v_cur) || '. Say why you are correcting it.',
                              'needs_reason', true);
  end if;
  if app.step_rank(p_step) > app.step_rank(v_cur) and a.step_at is not null and v_at < a.step_at then
    return jsonb_build_object('ok', false, 'error', app.step_label(p_step) || ' can''t be before ' || app.step_label(v_cur) || ' ('
                              || to_char(a.step_at at time zone 'Africa/Nairobi', 'DD/MM HH24:MI') || ').');
  end if;
  perform app.put_step(p_line, p_step, v_at, 'staff', null, null, null, p_reason);
  return jsonb_build_object('ok', true, 'step', p_step);
end
$$;
revoke all on function public.set_truck_step(uuid, text, timestamptz, text) from public, anon;
grant execute on function public.set_truck_step(uuid, text, timestamptz, text) to authenticated;

-- A problem on the truck (null = cleared). The step stays.
create or replace function public.set_truck_problem(p_line uuid, p_status uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  a      public.allocation_trucks;
  j      public.allocation_jobs;
  sn     public.statuses;
  v_old  text;
  v_step text;
begin
  select * into a from public.allocation_trucks t where t.id = p_line;
  select * into j from public.allocation_jobs x where x.id = a.job_id;
  if a.id is null or not app.can_move_line(a.base_id, a.date) then
    return jsonb_build_object('ok', false, 'error', 'You can''t change this truck.');
  end if;
  if a.status <> 'active' or a.finished_how = 'moved' then
    return jsonb_build_object('ok', false, 'error', 'This truck is no longer on the job. Reload the page.');
  end if;
  if exists (select 1 from public.statuses s where s.id = j.status_id and s.name = 'Cancelled') then
    return jsonb_build_object('ok', false, 'error', 'This job was cancelled.');
  end if;
  if p_status is not null then
    select * into sn from public.statuses s where s.id = p_status and s.active and s.problem;
    if sn.id is null then
      return jsonb_build_object('ok', false, 'error', 'Choose a problem from the list.');
    end if;
  end if;
  if a.problem_status_id is not distinct from p_status then
    return jsonb_build_object('ok', true);
  end if;
  select s.name into v_old from public.statuses s where s.id = a.problem_status_id;
  v_step := app.line_step(p_line);
  update public.allocation_trucks t
     set problem_status_id = p_status,
         problem_at = case when p_status is null then null else now() end,
         -- an old problem status on the truck: its step becomes its status again
         truck_status_id = case when exists (select 1 from public.statuses s where s.id = t.truck_status_id and s.problem)
                                then (select s.id from public.statuses s where s.step = v_step) else t.truck_status_id end
   where t.id = p_line;
  insert into public.truck_steps (line_id, truck_id, date, base_id, kind, at, source, by_name, note)
  values (a.id, a.truck_id, a.date, a.base_id, case when p_status is null then 'problem_cleared' else 'problem' end, now(), 'staff',
          (select p.full_name from public.profiles p where p.id = auth.uid()),
          coalesce(sn.name, v_old));
  return jsonb_build_object('ok', true);
end
$$;
revoke all on function public.set_truck_problem(uuid, uuid) from public, anon;
grant execute on function public.set_truck_problem(uuid, uuid) to authenticated;

-- A job's status: a step moves every truck forward to it (never back); a problem goes on every truck;
-- Completed finishes the trucks. Copied from 20261210000600_truck_status.sql with those changes.
create or replace function public.set_job_status(p_job uuid, p_status uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  j  public.allocation_jobs;
  so text;
  sn public.statuses;
  x  record;
begin
  select * into j from public.allocation_jobs where id = p_job;
  if j.id is null or not app.can_write_allocations(j.base_id, j.date) then
    return jsonb_build_object('ok', false, 'error', 'You can''t change this job.');
  end if;
  select * into sn from public.statuses where id = p_status and active;
  if sn.id is null or sn.system_only then
    return jsonb_build_object('ok', false, 'error', 'Choose a status from the list.');
  end if;
  if sn.name = 'Cancelled' then
    return jsonb_build_object('ok', false, 'error', 'To cancel a job, use Cancel job (it asks for the reason).');
  end if;
  select s.name into so from public.statuses s where s.id = j.status_id;
  if so = 'Cancelled' then
    return jsonb_build_object('ok', false, 'error', 'This job was cancelled.');
  end if;
  if j.status_id is not distinct from p_status then
    return jsonb_build_object('ok', true);
  end if;

  if sn.step is not null then
    for x in
      select a.id from public.allocation_trucks a
       where a.job_id = p_job and a.status = 'active' and a.finished_at is null
         and app.step_rank(app.line_step(a.id)) < app.step_rank(sn.step)
    loop
      perform app.put_step(x.id, sn.step, now(), 'staff', null, null, 'Whole job');
    end loop;
    if not exists (select 1 from public.allocation_trucks a where a.job_id = p_job and a.status = 'active') then
      update public.allocation_jobs set status_id = p_status where id = p_job;
    end if;
    perform app.sync_job_status(p_job);
  elsif sn.problem then
    for x in
      select a.id from public.allocation_trucks a
       where a.job_id = p_job and a.status = 'active' and a.finished_at is null
         and a.problem_status_id is distinct from p_status
    loop
      perform public.set_truck_problem(x.id, p_status);
    end loop;
  else
    update public.allocation_jobs set status_id = p_status where id = p_job;
    update public.allocation_trucks a set truck_status_id = null
     where a.job_id = p_job and a.truck_status_id is not null and a.finished_at is null;
    if sn.name = 'Completed' then
      update public.allocation_trucks a set finished_at = now(), finished_how = 'job_completed'
       where a.job_id = p_job and a.status = 'active' and a.finished_at is null;
    end if;
  end if;
  insert into public.allocation_changes (date, base_id, job_id, kind, detail)
  values (j.date, j.base_id, j.id, 'status_changed',
          case when sn.problem then 'Problem on every truck: ' || sn.name
               else 'Status: ' || coalesce(so, '—') || ' → ' || sn.name end);
  return jsonb_build_object('ok', true);
end
$$;

-- ===========================================================================
-- 6. GPS: steps from site visits
-- ===========================================================================
-- The sites that matter for a truck line.
--   exact   the job's exact sites, else its To place's sites
--   client  the job client's sites (gate / yard), for when there is no exact site
--   loading the From place's sites, else every loading site
--   queue   the job client's queue sites
create or replace function app.line_sites(p_line uuid, out exact bigint[], out client bigint[], out loading bigint[], out queue bigint[])
language sql stable security definer set search_path = ''
as $$
  with l as (
    select a.id, j.id as job_id, j.client_id, j.from_place_id, j.to_place_id
      from public.allocation_trucks a join public.allocation_jobs j on j.id = a.job_id where a.id = p_line
  ), js as (
    select coalesce(array_agg(s.wialon_geofence_id), '{}') ids from public.allocation_job_sites s, l where s.job_id = l.job_id
  ), tp as (
    select coalesce(array_agg(g.wialon_geofence_id), '{}') ids from public.place_geofences g, l where g.place_id = l.to_place_id
  ), fp as (
    select coalesce(array_agg(g.wialon_geofence_id), '{}') ids from public.place_geofences g, l where g.place_id = l.from_place_id
  )
  select case when cardinality(js.ids) > 0 then js.ids else tp.ids end,
         (select coalesce(array_agg(c.wialon_geofence_id), '{}') from public.client_geofences c, l
           where c.client_id = l.client_id and c.role = 'site'),
         case when cardinality(fp.ids) > 0 then fp.ids
              else (select coalesce(array_agg(g.wialon_id), '{}') from public.gps_geofences g where g.site_type = 'loading') end,
         (select coalesce(array_agg(c.wialon_geofence_id), '{}') from public.client_geofences c, l
           where c.client_id = l.client_id and c.role = 'queue')
    from js, tp, fp
$$;

-- Visits of a truck since a time: only visits to geofences that still have the visit's name, with
-- left = null while the truck is still inside.
create or replace function app.truck_visits_since(p_truck uuid, p_since timestamptz)
returns table (geofence_id bigint, name text, site_type text, arrived_at timestamptz, left_at timestamptz, inside interval)
language sql stable security definer set search_path = ''
as $$
  select v.geofence_id, v.geofence_name, g.site_type, v.arrived_at,
         case when v.ongoing then null else v.left_at end,
         (case when v.ongoing then greatest(v.left_at, now()) else v.left_at end) - v.arrived_at
    from public.site_visits v
    join public.gps_geofences g on g.wialon_id = v.geofence_id and g.name = v.geofence_name
   where v.truck_id = p_truck
     and (case when v.ongoing then greatest(v.left_at, now()) else v.left_at end) >= p_since
   order by v.arrived_at
$$;

-- The customer sites GPS may use for a line: its exact sites; else the client's sites, but only when exactly
-- one of them was visited for 10 minutes or more (several = "check", never guessed).
create or replace function app.line_customer_sites(p_line uuid, p_since timestamptz) returns bigint[]
language plpgsql stable security definer set search_path = ''
as $$
declare
  s     record;
  v_hit bigint[];
  v_tr  uuid;
begin
  select * into s from app.line_sites(p_line);
  if cardinality(s.exact) > 0 then
    return s.exact;
  end if;
  select a.truck_id into v_tr from public.allocation_trucks a where a.id = p_line;
  select coalesce(array_agg(distinct v.geofence_id), '{}') into v_hit
    from app.truck_visits_since(v_tr, p_since) v
   where v.geofence_id = any (s.client) and v.inside >= app.min_inside();
  return case when cardinality(v_hit) = 1 then v_hit else '{}'::bigint[] end;
end
$$;

-- Steps from GPS for one line. Returns how many steps it set.
create or replace function app.gps_steps_for_line(p_line uuid) returns int
language plpgsql security definer set search_path = ''
as $$
declare
  a      public.allocation_trucks;
  s      record;
  v      record;
  v_cs   bigint[];
  v_rank int;
  v_t    timestamptz;
  v_mid  timestamptz;
  v_n    int := 0;
  v_min  interval := app.min_inside();
begin
  select * into a from public.allocation_trucks where id = p_line;
  v_mid := a.date::timestamp at time zone 'Africa/Nairobi';
  v_t := coalesce(a.step_at, v_mid);
  v_rank := app.step_rank(app.line_step(p_line));
  select * into s from app.line_sites(p_line);
  v_cs := app.line_customer_sites(p_line, v_mid);

  for v in select * from app.truck_visits_since(a.truck_id, v_t) loop
    exit when v_rank >= 7;
    continue when v.inside < v_min;
    if v.geofence_id = any (v_cs) then
      if v_rank < 4 then
        perform app.put_step(p_line, 'arrived', greatest(v.arrived_at, v_t), 'gps', v.geofence_id, v.name);
        v_t := greatest(v.arrived_at, v_t); v_rank := 4; v_n := v_n + 1;
      end if;
      if v_rank in (4, 5) and v.left_at is not null and v.left_at >= v_t then
        if v_rank = 4 then
          perform app.put_step(p_line, 'offloaded', v.left_at, 'gps', v.geofence_id, v.name, 'GPS: left the client');
          v_n := v_n + 1;
        end if;
        perform app.put_step(p_line, 'on_way_back', v.left_at, 'gps', v.geofence_id, v.name);
        v_t := v.left_at; v_rank := 6; v_n := v_n + 1;
      end if;
    elsif v.geofence_id = any (s.loading) and v_rank <= 2 then
      if v_rank < 2 then
        perform app.put_step(p_line, 'loading', greatest(v.arrived_at, v_t), 'gps', v.geofence_id, v.name);
        v_t := greatest(v.arrived_at, v_t); v_rank := 2; v_n := v_n + 1;
      end if;
      if v.left_at is not null and v.left_at >= v_t then
        perform app.put_step(p_line, 'on_way', v.left_at, 'gps', v.geofence_id, v.name);
        v_t := v.left_at; v_rank := 3; v_n := v_n + 1;
      end if;
    elsif v.site_type = 'yard' and v_rank in (5, 6) and v.arrived_at >= v_t then
      perform app.put_step(p_line, 'back_in_yard', v.arrived_at, 'gps', v.geofence_id, v.name);
      v_t := v.arrived_at; v_rank := 7; v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end
$$;

-- Called at the end of every gps-sync run (service role only). For each truck, its latest open line:
-- not cancelled or completed, not a shunting job, allocated from the tracking start; a line still at
-- Allocated only on today's or yesterday's allocation (an old unused line never starts moving).
create or replace function public.apply_gps_steps() returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  x     record;
  v_n   int := 0;
  v_l   int := 0;
begin
  perform set_config('app.gps_steps', 'on', true);
  for x in
    select distinct on (a.truck_id) a.id
      from public.allocation_trucks a
      join public.allocation_jobs j on j.id = a.job_id
      join public.job_types jt on jt.id = j.job_type_id
      left join public.statuses s on s.id = j.status_id
     where a.status = 'active' and a.finished_at is null
       and a.date >= app.tracking_start() and a.date between app.today() - 14 and app.today()
       and coalesce(s.name, '') not in ('Cancelled', 'Completed', 'Replaced')
       and not jt.is_shunting
       and (a.date >= app.today() - 1 or app.step_rank(app.line_step(a.id)) >= 2)
     order by a.truck_id, a.date desc, app.slot_rank(a.slot) desc
  loop
    v_l := v_l + 1;
    v_n := v_n + app.gps_steps_for_line(x.id);
  end loop;
  perform set_config('app.gps_steps', 'off', true);
  return jsonb_build_object('ok', true, 'lines', v_l, 'steps', v_n);
end
$$;
revoke all on function public.apply_gps_steps() from public, anon, authenticated;
grant execute on function public.apply_gps_steps() to service_role;

-- ===========================================================================
-- 7. Still out: trucks that left and are not back
-- ===========================================================================
create or replace function app.open_lines(p_truck uuid, p_before date)
returns table (line_id uuid, date date, base_id text, job_id uuid, client_id uuid, to_place_id uuid, job_file text, step text, step_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select a.id, a.date, a.base_id, a.job_id, j.client_id, j.to_place_id, a.job_file, app.line_step(a.id), a.step_at
    from public.allocation_trucks a
    join public.allocation_jobs j on j.id = a.job_id
    join public.job_types jt on jt.id = j.job_type_id
    left join public.statuses s on s.id = j.status_id
   where a.truck_id = p_truck and a.status = 'active' and a.finished_at is null
     and a.date < p_before and a.date >= app.tracking_start() and a.date >= p_before - 30
     and coalesce(s.name, '') not in ('Cancelled', 'Completed', 'Replaced')
     and not jt.is_shunting
     and app.step_rank(app.line_step(a.id)) between 2 and 6
$$;

-- Saving an allocation: the Stage 2 save is kept as it is (moved to app.allocation_plan_stage2); this one
-- first asks about trucks still out from an earlier day, then applies the answers:
--   "yard"  the earlier line gets Back in Yard now
--   "move"  the earlier line is finished as moved; the new line carries its step when it is the same work
--           (same client and the same Job File, or the same client and To place)
alter function public.save_allocation_plan(jsonb) rename to allocation_plan_stage2;
alter function public.allocation_plan_stage2(jsonb) set schema app;
revoke all on function app.allocation_plan_stage2(jsonb) from public, anon, authenticated;

create or replace function public.save_allocation_plan(p jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_date   date;
  v_ans    jsonb := coalesce(p -> 'still_out', '{}'::jsonb);
  v_ask    jsonb := '[]'::jsonb;
  v_todo   jsonb := '[]'::jsonb;
  r        jsonb;
  x        record;
  n        record;
  v_label  text;
begin
  begin
    v_date := (p ->> 'date')::date;
  exception when others then
    v_date := null;
  end;

  if v_date is not null and app.can_write_allocations(p ->> 'base_id', v_date) then
    for x in
      select distinct o.*, k.plate, k.id as truck_id, c.name as client
        from jsonb_array_elements(coalesce(p -> 'jobs', '[]'::jsonb)) jj
        cross join lateral jsonb_array_elements(coalesce(jj -> 'trucks', '[]'::jsonb)) tt
        join public.trucks k on k.id = nullif(tt ->> 'truck_id', '')::uuid
        cross join lateral app.open_lines(k.id, v_date) o
        left join public.clients c on c.id = o.client_id
       where not coalesce((jj ->> 'removed')::boolean, false)
    loop
      if v_ans ->> x.line_id::text in ('yard', 'move') then
        v_todo := v_todo || jsonb_build_object('line_id', x.line_id, 'truck_id', x.truck_id, 'answer', v_ans ->> x.line_id::text,
                                               'client_id', x.client_id, 'to_place_id', x.to_place_id, 'job_file', x.job_file,
                                               'step', x.step, 'step_at', x.step_at, 'date', x.date, 'plate', x.plate);
      else
        v_ask := v_ask || jsonb_build_object('line_id', x.line_id, 'truck_id', x.truck_id, 'plate', x.plate, 'date', x.date,
                                             'step', x.step, 'step_label', app.step_label(x.step), 'step_at', x.step_at,
                                             'client', x.client, 'job_file', x.job_file);
      end if;
    end loop;
    if jsonb_array_length(v_ask) > 0 then
      return jsonb_build_object('ok', false, 'still_out', v_ask, 'errors', (
        select jsonb_agg(jsonb_build_object('code', 'still_out', 'field', 'truck', 'message',
               (e ->> 'plate') || ' is still out from ' || to_char((e ->> 'date')::date, 'DD/MM') || ' (' || (e ->> 'step_label') || '). Back in yard, or move it to this job?'))
          from jsonb_array_elements(v_ask) e));
    end if;
  end if;

  r := app.allocation_plan_stage2(p);
  if not coalesce((r ->> 'ok')::boolean, false) then
    return r;
  end if;

  -- a truck added now to a job that has moved on (e.g. Loading) starts at Allocated; the job follows it
  for x in
    select a.id, a.job_id from public.allocation_trucks a
      join public.allocation_jobs j on j.id = a.job_id
      join public.statuses s on s.id = j.status_id
     where a.job_id in (select (e #>> '{}')::uuid from jsonb_array_elements(r -> 'job_ids') e where e <> 'null'::jsonb)
       and a.status = 'active' and a.created_at = now() and j.created_at < now() and a.truck_status_id is null
       and app.step_rank(s.step) > 1
  loop
    update public.allocation_trucks t set truck_status_id = (select s.id from public.statuses s where s.step = 'allocated') where t.id = x.id;
    perform app.sync_job_status(x.job_id);
  end loop;

  for x in select t.value as e from jsonb_array_elements(v_todo) t loop
    select a.id, a.job_id, j.client_id, j.to_place_id, a.job_file into n
      from public.allocation_trucks a join public.allocation_jobs j on j.id = a.job_id
     where a.truck_id = (x.e ->> 'truck_id')::uuid and a.date = v_date and a.base_id = p ->> 'base_id' and a.status = 'active'
     order by a.created_at desc limit 1;
    v_label := to_char(v_date, 'DD/MM');
    if x.e ->> 'answer' = 'yard' then
      perform app.put_step((x.e ->> 'line_id')::uuid, 'back_in_yard', now(), 'staff', null, null,
                           'Marked back in yard when put on the ' || v_label || ' allocation');
    else
      update public.allocation_trucks t set finished_at = now(), finished_how = 'moved', moved_to_line = n.id
       where t.id = (x.e ->> 'line_id')::uuid;
      insert into public.truck_steps (line_id, truck_id, date, base_id, kind, at, source, by_name, note)
      select a.id, a.truck_id, a.date, a.base_id, 'moved', now(), 'staff',
             (select p2.full_name from public.profiles p2 where p2.id = auth.uid()),
             'Moved to the ' || v_label || ' allocation (' || coalesce((select c.name from public.clients c where c.id = n.client_id), 'job') || ')'
        from public.allocation_trucks a where a.id = (x.e ->> 'line_id')::uuid;
      perform app.sync_job_status((select a.job_id from public.allocation_trucks a where a.id = (x.e ->> 'line_id')::uuid));
      -- the same work carries on: the new line starts at the step the truck is at
      if n.id is not null and n.client_id is not null and n.client_id = (x.e ->> 'client_id')::uuid
         and ((n.job_file is not null and n.job_file = x.e ->> 'job_file')
              or (n.to_place_id is not null and n.to_place_id = (x.e ->> 'to_place_id')::uuid))
         and app.step_rank(x.e ->> 'step') > app.step_rank(app.line_step(n.id)) then
        update public.allocation_trucks t
           set truck_status_id = (select s.id from public.statuses s where s.step = x.e ->> 'step'),
               step_at = (x.e ->> 'step_at')::timestamptz
         where t.id = n.id;
        insert into public.truck_steps (line_id, truck_id, date, base_id, kind, step, at, source, by_name, note)
        select a.id, a.truck_id, a.date, a.base_id, 'carried', x.e ->> 'step', coalesce((x.e ->> 'step_at')::timestamptz, now()), 'staff',
               (select p2.full_name from public.profiles p2 where p2.id = auth.uid()),
               'Carried on from ' || to_char((x.e ->> 'date')::date, 'DD/MM') || ' (' || app.step_label(x.e ->> 'step') || ')'
          from public.allocation_trucks a where a.id = n.id;
        perform app.sync_job_status(n.job_id);
      end if;
    end if;
  end loop;
  return r;
end
$$;
revoke all on function public.save_allocation_plan(jsonb) from public, anon;
grant execute on function public.save_allocation_plan(jsonb) to authenticated;

-- ===========================================================================
-- 8. Reading progress: the day's trucks and those still out, with steps, hints and time at the client
-- ===========================================================================
create or replace function public.truck_progress(p_date date, p_base text)
returns table (
  line_id uuid, truck_id uuid, plate text, line_date date, slot text, job_id uuid, client text, job_file text,
  step text, step_at timestamptz, problem text, finished_at timestamptz, finished_how text, moved_to date,
  still_out boolean, steps jsonb, hints text[], queue_hours numeric, inside_hours numeric, site_time_source text,
  site_name text, can_move boolean
)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  l        record;
  s        record;
  v_cs     bigint[];
  v_mid    timestamptz;
  v_end    timestamptz;
  v_hint   text[];
  v_q      numeric;
  v_in     numeric;
  v_src    text;
  v_site   text;
  v_known  bigint[];
  v_arr    timestamptz;
  v_off    timestamptz;
  x        record;
begin
  if not (app.is_active_user() and app.can_read_date(p_date) and app.base_ok(p_base)) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  for l in
    select a.*, k.plate, j.client_id, c.name as client_name, sp.name as problem_name,
           (a.date < p_date) as out_flag, j.status_id as job_status, mv.date as moved_date
      from public.allocation_trucks a
      join public.allocation_jobs j on j.id = a.job_id
      join public.trucks k on k.id = a.truck_id
      left join public.clients c on c.id = j.client_id
      left join public.statuses sp on sp.id = a.problem_status_id
      left join public.allocation_trucks mv on mv.id = a.moved_to_line
      left join public.statuses js on js.id = j.status_id
     where a.base_id = p_base and a.status = 'active' and coalesce(js.name, '') <> 'Cancelled'
       and (a.date = p_date
            or (a.id in (select o.line_id from app.open_lines(a.truck_id, p_date) o)))
     order by a.date, k.plate
  loop
    v_mid := l.date::timestamp at time zone 'Africa/Nairobi';
    v_end := coalesce(l.finished_at, now());
    select * into s from app.line_sites(l.id);
    v_cs := app.line_customer_sites(l.id, v_mid);
    v_known := v_cs || s.loading || s.queue || s.client;
    v_hint := '{}';
    v_q := null; v_in := null; v_src := null; v_site := null;

    -- time in the queue and inside the client's site (GPS)
    select sum(extract(epoch from least(coalesce(v.left_at, now()), v_end) - greatest(v.arrived_at, v_mid)) / 3600)
             filter (where v.geofence_id = any (s.queue)),
           sum(extract(epoch from least(coalesce(v.left_at, now()), v_end) - greatest(v.arrived_at, v_mid)) / 3600)
             filter (where v.geofence_id = any (v_cs)),
           max(v.name) filter (where v.geofence_id = any (v_cs))
      into v_q, v_in, v_site
      from app.truck_visits_since(l.truck_id, v_mid) v
     where v.inside >= app.min_inside() and v.arrived_at < v_end
       and (v.geofence_id = any (s.queue) or v.geofence_id = any (v_cs));
    if v_in is not null then
      v_src := 'gps';
    else
      -- from the steps people tapped
      select max(t.at) filter (where t.step = 'arrived'), max(t.at) filter (where t.step = 'offloaded')
        into v_arr, v_off
        from public.truck_steps t where t.line_id = l.id and t.kind = 'step' and t.voided_at is null;
      if v_arr is not null and v_off is not null and v_off > v_arr then
        v_in := extract(epoch from v_off - v_arr) / 3600;
        v_src := 'staff';
      end if;
    end if;

    -- hints for a truck still on its job
    if l.finished_at is null then
      if cardinality(s.exact) = 0 and cardinality(v_cs) = 0 then
        select array_agg(distinct v.name order by v.name) into v_hint
          from app.truck_visits_since(l.truck_id, v_mid) v
         where v.geofence_id = any (s.client) and v.inside >= app.min_inside();
        if cardinality(v_hint) > 1 then
          v_hint := array['Check: visited ' || cardinality(v_hint) || ' of the client''s sites (' || array_to_string(v_hint, ', ') || '). Pick the exact site.'];
        else
          v_hint := '{}';
        end if;
      end if;
      for x in
        select v.* from app.truck_visits_since(l.truck_id, greatest(v_mid, coalesce(l.step_at, v_mid))) v
         where v.geofence_id = any (s.queue) and v.left_at is null
         order by v.arrived_at desc limit 1
      loop
        v_hint := v_hint || ('Waiting outside ' || x.name || ' since ' || to_char(x.arrived_at at time zone 'Africa/Nairobi', 'HH24:MI'));
      end loop;
      for x in
        select v.* from app.truck_visits_since(l.truck_id, greatest(v_mid, coalesce(l.step_at, v_mid))) v
         where v.inside >= app.min_inside() and not (v.geofence_id = any (v_known))
           and (v.site_type = 'customer' or exists (select 1 from public.client_geofences c where c.wialon_geofence_id = v.geofence_id))
         order by v.arrived_at desc limit 1
      loop
        v_hint := v_hint || ('Stopped at ' || x.name || ' (not on this job) '
                   || case when x.left_at is null then 'since ' || to_char(x.arrived_at at time zone 'Africa/Nairobi', 'HH24:MI')
                           else to_char(x.arrived_at at time zone 'Africa/Nairobi', 'HH24:MI') || '–' || to_char(x.left_at at time zone 'Africa/Nairobi', 'HH24:MI') end);
      end loop;
      for x in
        select g.* from public.gps_stops g
         where g.truck_id = l.truck_id and g.minutes >= 30 and coalesce(cardinality(g.geofence_ids), 0) = 0
           and g.ended_at >= greatest(v_mid, coalesce(l.step_at, v_mid))
         order by g.started_at desc limit 1
      loop
        v_hint := v_hint || ('Stopped ' || case when x.minutes >= 120 then round(x.minutes / 60.0, 1) || ' h' else x.minutes || ' min' end
                   || ' at ' || coalesce(nullif(x.place, ''), 'an unknown place') || ' (no site) from '
                   || to_char(x.started_at at time zone 'Africa/Nairobi', 'HH24:MI'));
      end loop;
    end if;

    line_id := l.id; truck_id := l.truck_id; plate := l.plate; line_date := l.date; slot := l.slot;
    job_id := l.job_id; client := l.client_name; job_file := l.job_file;
    step := app.line_step(l.id); step_at := l.step_at; problem := l.problem_name;
    finished_at := l.finished_at; finished_how := l.finished_how; moved_to := l.moved_date;
    still_out := l.out_flag;
    steps := (select coalesce(jsonb_agg(jsonb_build_object('kind', t.kind, 'step', t.step, 'at', t.at, 'source', t.source,
                                                           'by', t.by_name, 'site', t.site_name, 'note', t.note, 'reason', t.reason)
                                        order by t.at, t.created_at), '[]'::jsonb)
                from public.truck_steps t where t.line_id = l.id and t.voided_at is null);
    hints := v_hint;
    queue_hours := round(v_q, 1); inside_hours := round(v_in, 1); site_time_source := v_src; site_name := v_site;
    can_move := app.can_move_line(l.base_id, l.date);
    return next;
  end loop;
end
$$;
revoke all on function public.truck_progress(date, text) from public, anon;
grant execute on function public.truck_progress(date, text) to authenticated;

-- 20261221110837 cleanup
-- Stage 2C: cleanup (built 21/12/2026). Nothing is dropped and no data changes; old functions are kept
-- (for the rollback) but signed-in users can no longer call them.
--
--  1. public.save_allocations: the old save. The app saves through public.save_allocation_plan, which
--     adds the Stage 2 owner rules and the Stage 2B still-out question and then calls this one. Calling it
--     directly skipped both. Now only the database itself (security definer functions) can call it.
--  2. public.set_truck_status: changed a truck's status with no step history, time or reason. Trucks now
--     move with set_truck_step / set_truck_problem (Stage 2B).
--  3. public.job_file_search: the first Job File search; the app uses job_file_find (Stage 2).
--  4. places.wialon_geofence_id: the single site of a place, replaced by place_geofences (Stage 1B, which
--     copied it). Any value set since is copied again; the column is kept, marked as no longer used.

-- 1-3
revoke execute on function public.save_allocations(jsonb) from public, anon, authenticated;
revoke execute on function public.set_truck_status(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.job_file_search(text) from public, anon, authenticated;
comment on function public.save_allocations(jsonb) is
  'Internal since Stage 2C: called by app.allocation_plan_stage2 through public.save_allocation_plan. Not callable by users.';
comment on function public.set_truck_status(uuid, uuid) is
  'Retired in Stage 2C: use set_truck_step / set_truck_problem (they keep the step history). Not callable by users.';
comment on function public.job_file_search(text) is 'Retired in Stage 2C: use job_file_find. Not callable by users.';

-- 4
insert into public.place_geofences (place_id, wialon_geofence_id)
select p.id, p.wialon_geofence_id from public.places p
 where p.wialon_geofence_id is not null
   and not exists (select 1 from public.place_geofences g where g.place_id = p.id and g.wialon_geofence_id = p.wialon_geofence_id);
comment on column public.places.wialon_geofence_id is
  'No longer used (Stage 2C): a place''s sites are in place_geofences. Kept so no data is lost.';

-- 20261221115025 cargo_owner
-- Stage 3A: payer and cargo owner of a Job File. Full commented source: supabase/migrations/20261226000100_cargo_owner.sql
create or replace function app.name_base_key(p text) returns text
language sql immutable parallel safe set search_path = ''
as $$
  select app.name_key(regexp_replace(coalesce(p, ''),
    '(\s*[-–]\s*[0-9]{1,2}|\s*[-–]?\s*(USD|KES)(\s+A/?C)?)\s*$', '', 'i'))
$$;
comment on function app.name_base_key(text) is
  'name_key without an Ethos account ending: "KTDA - 1", "AGL Kenya USD", "Autoports Msa KES AC" -> KTDA, AGLKENYA, AUTOPORTSMSA.';

alter table public.client_ethos_names
  add column auto_from uuid references public.client_ethos_names (id);
comment on column public.client_ethos_names.auto_from is
  'Stage 3A: decided automatically, following this spelling of the same company (null = decided by a person).';

create or replace function app.link_name_variants(p_source text) returns int
language plpgsql security definer set search_path = ''
as $$
declare n int; m int;
begin
  update public.client_ethos_names f
     set kind = s.kind, client_id = s.client_id,
         decided_at = case when s.kind = 'pending' then null else coalesce(f.decided_at, now()) end,
         decided_by = null,
         auto_from = case when s.kind = 'pending' then null else f.auto_from end
    from public.client_ethos_names s
   where f.auto_from = s.id and f.source_system = p_source
     and (f.kind, f.client_id) is distinct from (s.kind, s.client_id);
  get diagnostics n = row_count;

  with d as (
    select app.name_base_key(e.ethos_name) b, count(distinct (e.kind, e.client_id)) k,
           (array_agg(e.kind))[1] kind, (array_agg(e.client_id))[1] client_id,
           (array_agg(e.id order by e.decided_at, e.id))[1] src
      from public.client_ethos_names e
     where e.source_system = p_source and e.kind <> 'pending' and e.auto_from is null
     group by 1
  )
  update public.client_ethos_names p
     set kind = d.kind, client_id = d.client_id, decided_at = now(), decided_by = null, auto_from = d.src
    from d
   where d.k = 1 and d.b is not null and p.source_system = p_source and p.kind = 'pending'
     and app.name_base_key(p.ethos_name) = d.b;
  get diagnostics m = row_count;
  return n + m;
end
$$;

create or replace function app.client_ethos_names_follow() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.link_name_variants(x.s) from (select distinct source_system s from public.client_ethos_names) x;
  return null;
end
$$;
create trigger follow_variants after insert on public.client_ethos_names
  for each statement execute function app.client_ethos_names_follow();

create table public.job_file_owners (
  job_file   text primary key check (job_file = app.job_file_base(job_file)),
  client_id  uuid not null references public.clients (id),
  reason     text,
  set_by     uuid references public.profiles (id) default auth.uid(),
  set_at     timestamptz not null default now()
);
comment on table public.job_file_owners is
  'Stage 3A: cargo owner of a Job File set by job control (the file number without -1/-2). Wins over the customer/consignee rule.';

alter table public.job_file_owners enable row level security;
create policy job_file_owners_read on public.job_file_owners for select to authenticated
  using ((select app.has_perm('job_control')) or (select app.has_perm('master_data')));
grant select on public.job_file_owners to authenticated;
grant all on public.job_file_owners to service_role;
create trigger audit after insert or update or delete on public.job_file_owners
  for each row execute function app.audit();

create or replace function app.file_owner_clients(p_file text) returns uuid[]
language sql stable security definer set search_path = ''
as $$
  select coalesce(
    (select array[f.client_id] from public.job_file_owners f where f.job_file = app.job_file_base(p_file)),
    (select case when cu.client_id is not null then array[cu.client_id]
                 when co.client_id is not null then array[co.client_id] end
       from public.ethos_sales_orders o
       left join public.client_ethos_names cu
         on cu.source_system = o.source_system and cu.ethos_name = trim(o.customer_name) and cu.kind = 'owner'
       left join public.client_ethos_names co
         on co.source_system = o.source_system and co.ethos_name = trim(o.consignee) and co.kind = 'owner'
      where o.name = p_file
      limit 1),
    '{}'::uuid[])
$$;
comment on function app.file_owner_clients(text) is
  'Stage 3A: the one cargo owner of a Job File: set by job control, else the customer''s client, else the consignee''s. Empty if not known.';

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
      select l.date, l.job_file, o.c
        from lines l
        cross join day
        cross join lateral unnest(app.file_owner_clients(l.job_file)) o(c)
       where l.date = day.d and l.job_file is not null
    ) x
   where x.client_id is not null;
$$;

create or replace function public.map_ethos_name(p_id uuid, p_kind text, p_client uuid default null) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v public.client_ethos_names; n int;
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
         decided_at = case when p_kind = 'pending' then null else now() end,
         auto_from = null
   where p.id = p_id;
  n := app.link_name_variants(v.source_system);
  return jsonb_build_object('ok', true);
end
$$;
revoke all on function public.map_ethos_name(uuid, text, uuid) from public, anon;
grant execute on function public.map_ethos_name(uuid, text, uuid) to authenticated;

create or replace function public.map_ethos_name_new_client(p_id uuid, p_name text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_name text := regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g'); v_client uuid; v_new boolean := false;
begin
  perform app.require_master_data();
  if length(v_name) < 2 then return jsonb_build_object('ok', false, 'error', 'Type the client''s name.'); end if;
  if not exists (select 1 from public.client_ethos_names where id = p_id) then
    return jsonb_build_object('ok', false, 'error', 'This spelling was not found.');
  end if;
  select c.id into v_client from public.clients c
   where app.normalize_name(c.name) = app.normalize_name(v_name) and c.merged_into_id is null and c.active;
  if v_client is null then
    if exists (select 1 from public.clients c where app.normalize_name(c.name) = app.normalize_name(v_name)) then
      return jsonb_build_object('ok', false, 'error', 'A client with this name exists but is merged or not active. Choose it under Master data first.');
    end if;
    insert into public.clients (name, created_by) values (v_name, auth.uid()) returning id into v_client;
    v_new := true;
  end if;
  return public.map_ethos_name(p_id, 'owner', v_client) || jsonb_build_object('client_id', v_client, 'new_client', v_new);
end
$$;
revoke all on function public.map_ethos_name_new_client(uuid, text) from public, anon;
grant execute on function public.map_ethos_name_new_client(uuid, text) to authenticated;

create or replace function public.set_job_file_owner(p_file text, p_client uuid, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_file text := app.job_file_base(trim(coalesce(p_file, '')));
begin
  if not app.has_perm('job_control') then
    raise exception 'Only job control can set the cargo owner of a Job File.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.ethos_sales_orders o where app.job_file_base(o.name) = v_file) then
    return jsonb_build_object('ok', false, 'error', 'This Job File was not found.');
  end if;
  if p_client is null then
    delete from public.job_file_owners where job_file = v_file;
    return jsonb_build_object('ok', true);
  end if;
  if not exists (select 1 from public.clients c where c.id = p_client and c.active and c.merged_into_id is null) then
    return jsonb_build_object('ok', false, 'error', 'Choose an active client.');
  end if;
  insert into public.job_file_owners (job_file, client_id, reason, set_by, set_at)
  values (v_file, p_client, nullif(trim(coalesce(p_reason, '')), ''), auth.uid(), now())
  on conflict (job_file) do update
    set client_id = excluded.client_id, reason = excluded.reason, set_by = excluded.set_by, set_at = excluded.set_at;
  return jsonb_build_object('ok', true);
end
$$;
revoke all on function public.set_job_file_owner(text, uuid, text) from public, anon;
grant execute on function public.set_job_file_owner(text, uuid, text) to authenticated;

create or replace function public.job_file_owner_list()
returns table (name text, status text, created date, payer text, payer_kind text, consignee text, consignee_kind text,
               owner_id uuid, owner_name text, owner_from text, rule_owner_name text, other_name text,
               allocated_to text, set_by_name text, set_at timestamptz, reason text, state text)
language plpgsql stable security definer set search_path = ''
as $$
declare v_today date := (now() at time zone 'Africa/Nairobi')::date;
begin
  if not app.has_perm('job_control') then
    raise exception 'Only job control can see this list.' using errcode = '42501';
  end if;
  return query
  with used as (
    select app.job_file_base(t.job_file) b, string_agg(distinct c.name, ' / ' order by c.name) clients,
           array_agg(distinct j.client_id) filter (where j.client_id is not null) ids
      from public.allocation_trucks t
      join public.allocation_jobs j on j.id = t.job_id
      left join public.clients c on c.id = j.client_id
     where t.job_file is not null and t.status = 'active' and t.date >= v_today - 30
     group by 1
  ), files as (
    select o.* from public.ethos_sales_orders o
     where o.docstatus < 2 and app.job_file_current(o.name) = o.name
       and ((o.docstatus = 1 and coalesce(o.status, '') not in ('Completed', 'Closed', 'Cancelled'))
            or exists (select 1 from used u where u.b = app.job_file_base(o.name)))
  ), x as (
    select f.name, f.status, (f.created_at at time zone 'Africa/Nairobi')::date created,
           f.customer_name, cu.kind cu_kind, cu.client_id cu_client,
           f.consignee, co.kind co_kind, co.client_id co_client,
           s.client_id s_client, s.reason, s.set_at, s.set_by,
           u.clients allocated, u.ids alloc_ids
      from files f
      left join public.client_ethos_names cu on cu.source_system = f.source_system and cu.ethos_name = trim(f.customer_name)
      left join public.client_ethos_names co on co.source_system = f.source_system and co.ethos_name = trim(f.consignee)
      left join public.job_file_owners s on s.job_file = app.job_file_base(f.name)
      left join used u on u.b = app.job_file_base(f.name)
  ), y as (
    select x.*,
           case when x.cu_kind = 'owner' then x.cu_client when x.co_kind = 'owner' then x.co_client end rule_client,
           case when x.cu_kind = 'owner' and x.co_kind = 'owner' and x.cu_client <> x.co_client then x.co_client end other_client
      from x
  )
  select y.name, y.status, y.created,
         y.customer_name, coalesce(y.cu_kind, 'pending'), y.consignee, case when y.consignee is null then null else coalesce(y.co_kind, 'pending') end,
         coalesce(y.s_client, y.rule_client),
         (select c.name from public.clients c where c.id = coalesce(y.s_client, y.rule_client)),
         case when y.s_client is not null then 'staff' when y.cu_kind = 'owner' then 'customer'
              when y.co_kind = 'owner' then 'consignee' end,
         (select c.name from public.clients c where c.id = y.rule_client),
         (select c.name from public.clients c where c.id = y.other_client),
         y.allocated,
         (select p.full_name from public.profiles p where p.id = y.set_by), y.set_at, y.reason,
         case when y.s_client is not null then 'set_by_staff'
              when y.other_client is not null then 'check'
              when y.rule_client is not null and y.alloc_ids is not null and not (y.rule_client = any (y.alloc_ids)) then 'check'
              when y.rule_client is null then 'not_known'
              else 'ok' end
    from y
   order by case when y.s_client is not null then 3 when y.other_client is not null
                   or (y.rule_client is not null and y.alloc_ids is not null and not (y.rule_client = any (y.alloc_ids))) then 0
                 when y.rule_client is null then 1 else 2 end,
            y.created desc nulls last, y.name;
end
$$;
revoke all on function public.job_file_owner_list() from public, anon;
grant execute on function public.job_file_owner_list() to authenticated;

grant execute on function app.name_base_key(text) to authenticated, service_role;

select app.link_name_variants(s) from (select distinct source_system s from public.client_ethos_names) x;
-- 20261222122655 ethos_matching
-- Stage 3: Ethos matching in the database (built 21/12/2026).
--
-- Unit of work = a truck-day-job: one truck, one date, one allocation job (its shift lines together).
-- Every Ethos delivery note gets one link row; each trip follows its note (trips are one-to-one with notes).
--
-- Levels (same rules as the 08/12-17/12 dry run, the "new rule" of the preview):
--   0. picked at allocation by a dispatcher                                  -> SURE
--   1. same truck + same slip number on the shift report, within 3 days      -> SURE
--   2. same truck + same Job File (amendments count), on the note's date,
--      else the latest earlier day within 2                                  -> SURE
--      (the same file on two jobs of different clients that day             -> CHECK)
--   3. same truck, same day (else latest earlier day within 2):
--      no Job File in Ethos, or the line has a different file                -> CHECK
--      one line without a file AND owner, route or description agrees        -> SUGGESTED
--      several lines and exactly one agrees                                  -> SUGGESTED
--      otherwise                                                             -> CHECK
--   no allocation line in 0-2 days                                           -> no allocation
--   cancelled in Ethos: linked -> CHECK; not linked -> cancelled
-- GPS supports a match but never makes one: gps = agrees | disagrees | no_site | not_checked.
-- "GPS disagrees" keeps a SURE link out of "Ready to bill" until job control confirms it.
--
-- Job control decides: confirm (optionally choosing another line), not this truck's job, or back to automatic.
-- A Job File is written to the allocation only when job control confirms, and only where the line has none:
-- a Job File chosen by staff is never replaced. Confirmed and rejected links are never changed by the matcher;
-- a confirmed note cancelled in Ethos goes to CHECK (its link and confirmation are kept).
--
-- Runs: after each Ethos sync (changed records' dates only) and a full 60-day check every night.
-- Job control only (links show payers' files). Every change, the matcher's and people's (with who), is kept in
-- ethos_link_history, not in the audit log. Nothing is deleted. No Ethos writes.

-- ===========================================================================
-- 1. Helpers
-- ===========================================================================
create or replace function app.slip_key(p text) returns text
language sql immutable parallel safe set search_path = ''
as $$ select nullif(ltrim(lower(regexp_replace(coalesce(p, ''), '[^0-9A-Za-z]', '', 'g')), '0'), '') $$;

-- First meaningful word of a name ("Rift Valley Products Ltd" -> rift); for route and description checks.
create or replace function app.first_word(p text) returns text
language sql immutable parallel safe set search_path = ''
as $$
  select w from unnest(regexp_split_to_array(lower(coalesce(p, '')), '[^a-z0-9]+')) with ordinality x(w, i)
   where length(w) >= 3 and w not in ('the', 'ltd', 'limited', 'co', 'company', 'kenya', 'epz', 'and')
   order by i limit 1
$$;

-- Truck-day-jobs of one truck between two dates (cancelled jobs left out).
create or replace function app.match_units(p_truck uuid, p_from date, p_to date)
returns table (truck_id uuid, date date, job_id uuid, line_id uuid, line_ids uuid[], job_files text[], client_id uuid,
               from_place uuid, to_place uuid, job_type text, shunting boolean, base_id text)
language sql stable security definer set search_path = ''
as $$
  select a.truck_id, a.date, a.job_id, (array_agg(a.id order by a.slot nulls first, a.id))[1], array_agg(a.id order by a.id),
         coalesce(array_agg(distinct a.job_file) filter (where a.job_file is not null), '{}'),
         j.client_id, j.from_place_id, j.to_place_id, jt.name, coalesce(jt.is_shunting, false), j.base_id
    from public.allocation_trucks a
    join public.allocation_jobs j on j.id = a.job_id
    left join public.statuses s on s.id = j.status_id
    left join public.job_types jt on jt.id = j.job_type_id
   where a.truck_id = p_truck and a.status = 'active' and a.date between p_from and p_to
     and coalesce(s.name, '') <> 'Cancelled'
   group by a.truck_id, a.date, a.job_id, j.client_id, j.from_place_id, j.to_place_id, jt.name, jt.is_shunting, j.base_id
$$;

-- GPS support for a truck-day-job: did the truck visit the job's sites from the job date to the note date + 1?
create or replace function app.match_gps(p_truck uuid, p_job uuid, p_from date, p_to date) returns text
language sql stable security definer set search_path = ''
as $$
  with sites as (
    select s.wialon_geofence_id g from public.allocation_job_sites s where s.job_id = p_job
    union
    select pg.wialon_geofence_id from public.allocation_jobs j
      join public.place_geofences pg on pg.place_id in (j.to_place_id, j.from_place_id)
     where j.id = p_job
  )
  select case
    when not exists (select 1 from public.trucks t where t.id = p_truck and t.wialon_unit_id is not null) then 'not_checked'
    when not exists (select 1 from sites) then 'no_site'
    when exists (select 1 from public.site_visits v
                  where v.truck_id = p_truck and v.geofence_id in (select g from sites)
                    and v.arrived_at < ((p_to + 2)::timestamp at time zone 'Africa/Nairobi')
                    and v.left_at >= (p_from::timestamp at time zone 'Africa/Nairobi')) then 'agrees'
    else 'disagrees' end
$$;

-- ===========================================================================
-- 2. Links and their history
-- ===========================================================================
create table public.ethos_links (
  id            uuid primary key default gen_random_uuid(),
  kind          text not null check (kind in ('note', 'trip')),
  ethos_name    text not null,
  truck_id      uuid references public.trucks (id),
  rec_date      date not null,
  job_id        uuid references public.allocation_jobs (id) on delete set null,
  line_id       uuid references public.allocation_trucks (id) on delete set null,
  unit_date     date,
  level         text not null check (level in ('sure', 'suggested', 'check', 'no_allocation', 'cancelled')),
  method        text,
  reason        text,
  suggest_file  text,
  gps           text check (gps in ('agrees', 'disagrees', 'no_site', 'not_checked')),
  cancelled     boolean not null default false,
  state         text not null default 'auto' check (state in ('auto', 'confirmed', 'rejected')),
  decided_by    uuid references public.profiles (id),
  decided_at    timestamptz,
  decision_note text,
  computed_at   timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (kind, ethos_name)
);
create index ethos_links_line_idx on public.ethos_links (truck_id, unit_date);
create index ethos_links_date_idx on public.ethos_links (rec_date);
create index ethos_links_job_idx on public.ethos_links (job_id);
comment on table public.ethos_links is
  'Stage 3: each Ethos delivery note / trip and the truck-day-job it belongs to (level, method, GPS, job control decision).';

create table public.ethos_link_history (
  id       bigint generated always as identity primary key,
  link_id  uuid not null references public.ethos_links (id) on delete cascade,
  at       timestamptz not null default now(),
  by_user  uuid references public.profiles (id),
  what     text not null,
  old      jsonb,
  new      jsonb
);
create index ethos_link_history_link_idx on public.ethos_link_history (link_id, at);

create or replace function app.ethos_link_track() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare k text[] := array['job_id', 'line_id', 'unit_date', 'level', 'method', 'reason', 'suggest_file', 'gps', 'cancelled', 'state', 'decision_note'];
        o jsonb; n jsonb;
begin
  n := (select jsonb_object_agg(e.key, e.value) from jsonb_each(to_jsonb(new)) e where e.key = any (k));
  if tg_op = 'UPDATE' then
    o := (select jsonb_object_agg(e.key, e.value) from jsonb_each(to_jsonb(old)) e where e.key = any (k));
    if o = n then return new; end if;
  end if;
  insert into public.ethos_link_history (link_id, by_user, what, old, new)
  values (new.id, auth.uid(),
          case when tg_op = 'INSERT' then 'found'
               when new.state is distinct from old.state then 'decision: ' || new.state
               else 'rechecked' end, o, n);
  return new;
end
$$;
create trigger track after insert or update on public.ethos_links for each row execute function app.ethos_link_track();
create trigger set_updated_at before update on public.ethos_links for each row execute function app.set_updated_at();
-- Not in the audit log (Ethos data; the audit log is readable outside job control). Who decided what and when is
-- kept in ethos_link_history, which only job control can read.

alter table public.ethos_links enable row level security;
alter table public.ethos_link_history enable row level security;
create policy ethos_links_read on public.ethos_links for select to authenticated using ((select app.has_perm('job_control')));
create policy ethos_link_history_read on public.ethos_link_history for select to authenticated using ((select app.has_perm('job_control')));
grant select on public.ethos_links, public.ethos_link_history to authenticated;
grant all on public.ethos_links, public.ethos_link_history to service_role;

create table app.match_runs (
  id        bigint generated always as identity primary key,
  at        timestamptz not null default now(),
  mode      text not null,
  date_from date,
  date_to   date,
  records   int not null default 0,
  changed   int not null default 0
);

-- ===========================================================================
-- 3. The matcher (computes; writes nothing)
-- ===========================================================================
create or replace function app.ethos_match_compute(p_from date, p_to date)
returns table (kind text, ethos_name text, truck_id uuid, rec_date date, job_id uuid, line_id uuid, unit_date date,
               level text, method text, reason text, suggest_file text, cancelled boolean)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  n record; t record; u record; x record;
  v_level text; v_method text; v_reason text; v_unit record; v_suggest text; v_cancel boolean;
  v_owner uuid; v_cw text; v_desc text; v_k int; v_n int; v_agree int; v_day date; v_keys text[];
  v_has boolean; u_job uuid; u_line uuid; u_date date;
begin
  create temp table if not exists pg_temp.match_notes (name text primary key, level text, method text, reason text,
    job_id uuid, line_id uuid, unit_date date, suggest_file text, docstatus int) on commit drop;
  truncate pg_temp.match_notes;

  for n in
    select d.name, d.docstatus, d.truck_id, d.posting_date, d.so_name, d.slips, d.customer_name, d.consignee
      from public.ethos_delivery_notes d
     where d.posting_date between p_from and p_to and not coalesce(d.is_return, false)
     order by d.posting_date, d.name
  loop
    v_level := null; v_method := null; v_reason := null; v_unit := null; v_suggest := null; v_has := false;
    v_cancel := n.docstatus = 2;

    if n.truck_id is null then
      v_level := 'no_allocation'; v_method := '-'; v_reason := 'no truck we know on the note';
    else
      -- 0. picked at allocation
      select u2.* into v_unit
        from public.allocation_note_picks p
        join public.allocation_trucks a on a.id = p.line_id and a.status = 'active'
        cross join lateral app.match_units(a.truck_id, a.date, a.date) u2
       where p.kind = 'note' and p.ethos_name = n.name and a.id = any (u2.line_ids)
       limit 1;
      if found and v_unit.job_id is not null then
        v_has := true; v_level := 'sure'; v_method := 'picked at allocation'; v_reason := 'picked by the dispatcher';
      end if;

      -- 1. slip number on the shift report, same truck, within 3 days
      if not v_has and cardinality(n.slips) > 0 then
        v_keys := array(select app.slip_key(s) from unnest(n.slips) s);
        select u2.*, tl.dn_or_gate_pass slip into x
          from public.trip_lines tl
          cross join lateral app.match_units(tl.truck_id, tl.date - 7, tl.date) u2
         where tl.truck_id = n.truck_id and tl.allocation_truck_id = any (u2.line_ids)
           and app.slip_key(tl.dn_or_gate_pass) = any (v_keys)
           and abs(tl.date - n.posting_date) <= 3
         order by abs(tl.date - n.posting_date), tl.date desc
         limit 1;
        if found then
          v_has := true; v_level := 'sure'; v_method := 'slip number'; v_reason := 'slip ' || x.slip || ' on the shift report';
          select x.truck_id, x.date, x.job_id, x.line_id, x.line_ids, x.job_files, x.client_id, x.from_place, x.to_place,
                 x.job_type, x.shunting, x.base_id into v_unit;
        end if;
      end if;

      -- 2. same Job File: the note's date, else the latest earlier day within 2
      if not v_has and n.so_name is not null then
        for v_k in 0..2 loop
          v_day := n.posting_date - v_k;
          select count(*), count(distinct u2.client_id) into v_n, v_agree
            from app.match_units(n.truck_id, v_day, v_day) u2
           where exists (select 1 from unnest(u2.job_files) f where app.job_file_base(f) = app.job_file_base(n.so_name));
          if v_n > 0 then
            select u2.* into v_unit from app.match_units(n.truck_id, v_day, v_day) u2
             where exists (select 1 from unnest(u2.job_files) f where app.job_file_base(f) = app.job_file_base(n.so_name))
             order by u2.line_id limit 1;
            v_has := true; v_method := 'job file';
            if v_agree > 1 then
              v_level := 'check'; v_reason := 'same job file on two jobs with different clients that day';
            else
              v_level := 'sure';
              v_reason := case when v_k = 0 then 'same job file, same day' else 'same job file, latest earlier line' end;
            end if;
            exit;
          end if;
        end loop;
      end if;

      -- 3. same truck and day (else the latest earlier day within 2)
      if not v_has then
        for v_k in 0..2 loop
          v_day := n.posting_date - v_k;
          select count(*) into v_n from app.match_units(n.truck_id, v_day, v_day);
          exit when v_n > 0;
        end loop;
        if v_n = 0 then
          v_level := 'no_allocation'; v_method := '-'; v_reason := 'no allocation line for the truck in 0-2 days';
        elsif n.so_name is null then
          select u2.* into v_unit from app.match_units(n.truck_id, v_day, v_day) u2 order by u2.line_id limit 1;
          v_has := true; v_level := 'check'; v_method := 'truck + date'; v_reason := 'no job file in Ethos';
        else
          v_owner := (app.file_owner_clients(n.so_name))[1];
          v_cw := app.first_word(coalesce(nullif(trim(n.consignee), ''), n.customer_name));
          select lower(coalesce(o.description, '') || ' ' || coalesce(o.bl_number, '') || ' ' || coalesce(o.job_location, ''))
            into v_desc from public.ethos_sales_orders o where o.name = n.so_name;
          select count(*) into v_n from app.match_units(n.truck_id, v_day, v_day) u2 where cardinality(u2.job_files) = 0;
          if v_n = 0 then
            select u2.* into v_unit from app.match_units(n.truck_id, v_day, v_day) u2 order by u2.line_id limit 1;
            v_has := true; v_level := 'check'; v_method := 'truck + date';
            v_reason := 'the line has a different job file (' || array_to_string(v_unit.job_files, ', ') || ')';
          else
            -- which of the lines without a file agree: owner, route or the order's description
            select count(*) into v_agree
              from app.match_units(n.truck_id, v_day, v_day) u2
              left join public.clients c on c.id = u2.client_id
              left join public.places pt on pt.id = u2.to_place
              left join public.places pf on pf.id = u2.from_place
             where cardinality(u2.job_files) = 0
               and ((v_owner is not null and v_owner = u2.client_id)
                    or (v_cw is not null and v_cw in (app.first_word(pt.name), app.first_word(pf.name), app.first_word(c.name)))
                    or (app.first_word(c.name) is not null and position(app.first_word(c.name) in coalesce(v_desc, '')) > 0));
            select u2.* into v_unit
              from app.match_units(n.truck_id, v_day, v_day) u2
              left join public.clients c on c.id = u2.client_id
              left join public.places pt on pt.id = u2.to_place
              left join public.places pf on pf.id = u2.from_place
             where cardinality(u2.job_files) = 0
             order by ((v_owner is not null and v_owner = u2.client_id)
                       or (v_cw is not null and v_cw in (app.first_word(pt.name), app.first_word(pf.name), app.first_word(c.name)))
                       or (app.first_word(c.name) is not null and position(app.first_word(c.name) in coalesce(v_desc, '')) > 0)) desc,
                      u2.line_id
             limit 1;
            v_has := true; v_method := 'truck + date';
            if v_agree = 1 then
              v_level := 'suggested'; v_suggest := n.so_name;
              v_reason := case when v_n = 1 then 'one possible line; owner, route or description agrees'
                               else v_n || ' possible lines; owner, route or description picks one' end;
            elsif v_n = 1 then
              v_level := 'check'; v_reason := 'one possible line, but owner, route and description don''t agree';
            else
              v_level := 'check'; v_reason := v_n || ' possible lines';
            end if;
          end if;
        end if;
      end if;
    end if;

    u_job := null; u_line := null; u_date := null;
    if v_has then u_job := v_unit.job_id; u_line := v_unit.line_id; u_date := v_unit.date; end if;
    if v_cancel then
      if v_has then v_level := 'check'; v_reason := 'cancelled in Ethos (' || v_reason || ')';
      else v_level := 'cancelled'; end if;
    end if;

    insert into pg_temp.match_notes values (n.name, v_level, v_method, v_reason, u_job, u_line, u_date, v_suggest, n.docstatus);
    kind := 'note'; ethos_name := n.name; truck_id := n.truck_id; rec_date := n.posting_date;
    job_id := u_job; line_id := u_line; unit_date := u_date; level := v_level; method := v_method; reason := v_reason;
    suggest_file := v_suggest; cancelled := v_cancel;
    return next;
  end loop;

  -- trips follow their note
  for t in
    select tr.name, tr.docstatus, tr.truck_id, (tr.departure_time at time zone 'Africa/Nairobi')::date d, tr.dn_name,
           mn.level, mn.method, mn.reason, mn.job_id, mn.line_id, mn.unit_date, mn.suggest_file, mn.docstatus note_status,
           nn.posting_date note_date
      from public.ethos_delivery_trips tr
      left join pg_temp.match_notes mn on mn.name = tr.dn_name
      left join public.ethos_delivery_notes nn on nn.name = tr.dn_name
     where (tr.departure_time at time zone 'Africa/Nairobi')::date between p_from and p_to
        or mn.name is not null
  loop
    kind := 'trip'; ethos_name := t.name; truck_id := t.truck_id; rec_date := coalesce(t.d, t.note_date);
    cancelled := t.docstatus = 2; suggest_file := null;
    if t.level is not null then
      job_id := t.job_id; line_id := t.line_id; unit_date := t.unit_date; level := t.level;
      method := 'via note ' || t.dn_name; reason := t.reason;
      if t.docstatus = 2 and t.note_status = 1 then
        level := 'check'; reason := 'trip cancelled, its delivery note is active';
      end if;
    else
      job_id := null; line_id := null; unit_date := null; method := '-';
      level := case when t.docstatus = 2 then 'cancelled' else 'no_allocation' end;
      reason := case when t.dn_name is null then 'trip without a delivery note' else 'its delivery note is not in the window' end;
    end if;
    return next;
  end loop;
end
$$;

-- ===========================================================================
-- 4. Writing the results (never over a decision of job control)
-- ===========================================================================
create or replace function app.ethos_match_apply(p_from date, p_to date, p_mode text default 'manual') returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare r record; v_gps text; v_n int := 0; v_changed int := 0; v_id uuid; v_old public.ethos_links;
begin
  for r in select * from app.ethos_match_compute(p_from, p_to) loop
    v_n := v_n + 1;
    v_gps := case when r.job_id is not null then app.match_gps(r.truck_id, r.job_id, r.unit_date, r.rec_date) end;
    select * into v_old from public.ethos_links l where l.kind = r.kind and l.ethos_name = r.ethos_name;
    if v_old.id is null then
      insert into public.ethos_links (kind, ethos_name, truck_id, rec_date, job_id, line_id, unit_date, level, method, reason,
                                      suggest_file, gps, cancelled)
      values (r.kind, r.ethos_name, r.truck_id, r.rec_date, r.job_id, r.line_id, r.unit_date, r.level, r.method, r.reason,
              r.suggest_file, v_gps, r.cancelled);
      v_changed := v_changed + 1;
    elsif v_old.state = 'auto' then
      update public.ethos_links l
         set truck_id = r.truck_id, rec_date = r.rec_date, job_id = r.job_id, line_id = r.line_id, unit_date = r.unit_date,
             level = r.level, method = r.method, reason = r.reason, suggest_file = r.suggest_file, gps = v_gps,
             cancelled = r.cancelled, computed_at = now()
       where l.id = v_old.id
         and (l.truck_id, l.rec_date, l.job_id, l.line_id, l.unit_date, l.level, l.method, l.reason, l.suggest_file, l.gps, l.cancelled)
             is distinct from (r.truck_id, r.rec_date, r.job_id, r.line_id, r.unit_date, r.level, r.method, r.reason, r.suggest_file, v_gps, r.cancelled);
      if found then v_changed := v_changed + 1; end if;
    else
      -- a decision of job control stays; a cancellation in Ethos sends it to CHECK; GPS is refreshed
      update public.ethos_links l
         set cancelled = r.cancelled,
             level = case when r.cancelled and v_old.state = 'confirmed' then 'check'
                          when not r.cancelled and v_old.cancelled and v_old.state = 'confirmed' then 'sure' else l.level end,
             reason = case when r.cancelled and not v_old.cancelled then 'cancelled in Ethos after the decision'
                           when not r.cancelled and v_old.cancelled then 'confirmed by job control' else l.reason end,
             gps = case when l.job_id is not null then app.match_gps(l.truck_id, l.job_id, l.unit_date, l.rec_date) else l.gps end,
             computed_at = now()
       where l.id = v_old.id
         and (r.cancelled is distinct from l.cancelled
              or (l.job_id is not null and app.match_gps(l.truck_id, l.job_id, l.unit_date, l.rec_date) is distinct from l.gps));
      if found then v_changed := v_changed + 1; end if;
    end if;
  end loop;
  insert into app.match_runs (mode, date_from, date_to, records, changed) values (p_mode, p_from, p_to, v_n, v_changed);
  return jsonb_build_object('records', v_n, 'changed', v_changed, 'from', p_from, 'to', p_to);
end
$$;

-- After a sync: only the dates around records changed since the last run. Night: the last 60 days.
create or replace function app.ethos_match_run(p_mode text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_last timestamptz; v_today date := (now() at time zone 'Africa/Nairobi')::date; v_from date; v_to date;
begin
  if p_mode = 'full' then
    return app.ethos_match_apply(v_today - 60, v_today, 'full');
  end if;
  select max(at) into v_last from app.match_runs;
  v_last := coalesce(v_last, now() - interval '2 days');
  select min(d), max(d) into v_from, v_to from (
    select posting_date d from public.ethos_delivery_notes where synced_at > v_last
    union all select (departure_time at time zone 'Africa/Nairobi')::date from public.ethos_delivery_trips where synced_at > v_last
    union all select date from public.allocation_trucks where updated_at > v_last
    union all select date from public.trip_lines where updated_at > v_last
  ) x where d >= v_today - 60;
  if v_from is null then
    insert into app.match_runs (mode, records, changed) values ('changed', 0, 0);
    return jsonb_build_object('records', 0, 'changed', 0);
  end if;
  -- a line counts for notes up to 2 days later; a slip for 3 days either side
  return app.ethos_match_apply(greatest(v_from - 3, v_today - 60), least(v_to + 3, v_today + 1), 'changed');
end
$$;

-- ===========================================================================
-- 5. Job control decisions
-- ===========================================================================
create or replace function app.require_job_control() returns void
language plpgsql stable set search_path = ''
as $$
begin
  if not app.has_perm('job_control') then
    raise exception 'Only job control can match Ethos records.' using errcode = '42501';
  end if;
end
$$;

-- Confirm a link (p_line: choose another allocation line of the same truck). Writes the note's Job File to the
-- truck-day-job's lines that have none; a file chosen by staff is kept. The trip follows its note.
create or replace function public.ethos_link_confirm(p_link uuid, p_line uuid default null, p_note text default null) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare l public.ethos_links; u record; v_line uuid; v_so text; v_kept text; v_wrote int := 0;
begin
  perform app.require_job_control();
  select * into l from public.ethos_links where id = p_link;
  if l.id is null then return jsonb_build_object('ok', false, 'error', 'Not found.'); end if;
  if l.kind = 'trip' then return jsonb_build_object('ok', false, 'error', 'Confirm its delivery note; the trip follows it.'); end if;
  v_line := coalesce(p_line, l.line_id);
  if v_line is null then return jsonb_build_object('ok', false, 'error', 'Choose the truck''s allocation line.'); end if;
  select u2.* into u from public.allocation_trucks a
    cross join lateral app.match_units(a.truck_id, a.date, a.date) u2
   where a.id = v_line and a.status = 'active' and v_line = any (u2.line_ids);
  if u.job_id is null then return jsonb_build_object('ok', false, 'error', 'That allocation line is not active.'); end if;
  if l.truck_id is not null and u.truck_id <> l.truck_id then
    return jsonb_build_object('ok', false, 'error', 'That line is another truck''s.');
  end if;
  if u.date not between l.rec_date - 7 and l.rec_date + 1 then
    return jsonb_build_object('ok', false, 'error', 'Choose a line from the week before the note.');
  end if;

  select so_name into v_so from public.ethos_delivery_notes where name = l.ethos_name;
  if v_so is not null then
    if exists (select 1 from unnest(u.job_files) f where app.job_file_base(f) = app.job_file_base(v_so)) then
      null;
    elsif cardinality(u.job_files) > 0 then
      v_kept := array_to_string(u.job_files, ', ');
    else
      begin
        update public.allocation_trucks a set job_file = v_so, job_file_state = null
         where a.id = any (u.line_ids) and a.job_file is null;
        get diagnostics v_wrote = row_count;
      exception when others then
        return jsonb_build_object('ok', false, 'error', sqlerrm);
      end;
    end if;
  end if;

  update public.ethos_links
     set job_id = u.job_id, line_id = u.line_id, unit_date = u.date, truck_id = coalesce(truck_id, u.truck_id),
         level = case when cancelled then 'check' else 'sure' end,
         method = case when p_line is not null and p_line is distinct from l.line_id then 'chosen by job control' else method end,
         reason = 'confirmed by job control', state = 'confirmed', decided_by = auth.uid(), decided_at = now(),
         decision_note = nullif(trim(coalesce(p_note, '')), ''),
         gps = app.match_gps(u.truck_id, u.job_id, u.date, l.rec_date)
   where id = l.id;
  update public.ethos_links t
     set job_id = u.job_id, line_id = u.line_id, unit_date = u.date,
         level = case when t.cancelled then 'check' else 'sure' end, method = 'via note ' || l.ethos_name,
         reason = 'its delivery note was confirmed', state = 'confirmed', decided_by = auth.uid(), decided_at = now(),
         gps = app.match_gps(u.truck_id, u.job_id, u.date, l.rec_date)
   where t.kind = 'trip' and t.ethos_name in (select tr.name from public.ethos_delivery_trips tr where tr.dn_name = l.ethos_name)
     and t.state <> 'rejected';
  return jsonb_build_object('ok', true, 'job_file_written', v_wrote > 0, 'job_file_kept', v_kept);
end
$$;

-- Not this truck's job: the note stays unlinked until job control says otherwise.
create or replace function public.ethos_link_reject(p_link uuid, p_note text default null) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare l public.ethos_links;
begin
  perform app.require_job_control();
  select * into l from public.ethos_links where id = p_link;
  if l.id is null then return jsonb_build_object('ok', false, 'error', 'Not found.'); end if;
  update public.ethos_links t
     set state = 'rejected', decided_by = auth.uid(), decided_at = now(), decision_note = nullif(trim(coalesce(p_note, '')), '')
   where t.id = l.id
      or (l.kind = 'note' and t.kind = 'trip' and t.ethos_name in (select tr.name from public.ethos_delivery_trips tr where tr.dn_name = l.ethos_name));
  return jsonb_build_object('ok', true);
end
$$;

-- Back to automatic: the matcher decides again (Job Files written earlier stay on the allocation).
create or replace function public.ethos_link_reset(p_link uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare l public.ethos_links;
begin
  perform app.require_job_control();
  select * into l from public.ethos_links where id = p_link;
  if l.id is null then return jsonb_build_object('ok', false, 'error', 'Not found.'); end if;
  update public.ethos_links t
     set state = 'auto', decided_by = auth.uid(), decided_at = now(), decision_note = null
   where t.id = l.id
      or (l.kind = 'note' and t.kind = 'trip' and t.ethos_name in (select tr.name from public.ethos_delivery_trips tr where tr.dn_name = l.ethos_name));
  perform app.ethos_match_apply(l.rec_date, l.rec_date, 'reset');
  return jsonb_build_object('ok', true);
end
$$;

-- Run now (job control): the given dates, at most 62 days.
create or replace function public.ethos_match_now(p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.require_job_control();
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 62 then
    return jsonb_build_object('ok', false, 'error', 'Choose up to 62 days.');
  end if;
  return jsonb_build_object('ok', true) || app.ethos_match_apply(p_from, p_to, 'manual');
end
$$;

-- ===========================================================================
-- 6. Reading (job control only)
-- ===========================================================================
-- Notes and trips with their line. ready = SURE, not cancelled, GPS not against it unless job control confirmed.
create or replace function public.ethos_link_list(p_from date, p_to date)
returns table (id uuid, kind text, ethos_name text, rec_date date, plate text, base_id text, level text, method text, reason text,
               gps text, cancelled boolean, state text, decided_by_name text, decided_at timestamptz, decision_note text,
               ready boolean, note_file text, suggest_file text, slips text, ethos_client text, ethos_status text,
               line_id uuid, unit_date date, line_file text, line_client text, route text, job_type text, shunting boolean)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_job_control();
  return query
  select l.id, l.kind, l.ethos_name, l.rec_date, k.plate, coalesce(j.base_id, k.base_id), l.level, l.method, l.reason,
         l.gps, l.cancelled, l.state, p.full_name, l.decided_at, l.decision_note,
         (l.level = 'sure' and not l.cancelled and l.state <> 'rejected' and (coalesce(l.gps, '') <> 'disagrees' or l.state = 'confirmed')),
         coalesce(n.so_name, tr.so_name), l.suggest_file, coalesce(n.slip_refs, array_to_string(tr.slips, ', ')),
         coalesce(nullif(trim(n.consignee), ''), n.customer_name), coalesce(n.status, tr.status),
         l.line_id, l.unit_date,
         (select string_agg(distinct a.job_file, ', ') from public.allocation_trucks a
           where a.job_id = l.job_id and a.truck_id = l.truck_id and a.status = 'active'),
         c.name, coalesce(pf.name, '?') || ' → ' || coalesce(pt.name, '?'), jt.name, coalesce(jt.is_shunting, false)
    from public.ethos_links l
    left join public.trucks k on k.id = l.truck_id
    left join public.allocation_jobs j on j.id = l.job_id
    left join public.clients c on c.id = j.client_id
    left join public.places pf on pf.id = j.from_place_id
    left join public.places pt on pt.id = j.to_place_id
    left join public.job_types jt on jt.id = j.job_type_id
    left join public.profiles p on p.id = l.decided_by
    left join public.ethos_delivery_notes n on l.kind = 'note' and n.name = l.ethos_name
    left join public.ethos_delivery_trips tr on l.kind = 'trip' and tr.name = l.ethos_name
   where l.rec_date between p_from and p_to
   order by l.rec_date desc, k.plate, l.kind, l.ethos_name;
end
$$;

-- Each truck-day-job: matched (best level of its notes) or why not.
--   left_out        Standby / Yard / Workshop
--   covered         a later day of a trip whose earlier day has a note (same truck, client and To place, every day allocated)
--   not_moved       under 5 km on GPS that day
--   may_come        a note may still come (last 7 days)
--   no_gps          no GPS to say whether it moved
--   moved_no_note   needs action
create or replace function public.truck_day_match_list(p_from date, p_to date)
returns table (truck_id uuid, plate text, date date, job_id uuid, line_id uuid, base_id text, job_type text, shunting boolean,
               client text, route text, job_files text, level text, notes text, why text, km numeric)
language plpgsql stable security definer set search_path = ''
as $$
declare v_today date := (now() at time zone 'Africa/Nairobi')::date;
begin
  perform app.require_job_control();
  return query
  with units as (
    select distinct on (a.truck_id, a.date, a.job_id) a.truck_id, a.date, a.job_id
      from public.allocation_trucks a
      join public.allocation_jobs j on j.id = a.job_id
      left join public.statuses s on s.id = j.status_id
     where a.status = 'active' and a.date between p_from and p_to and coalesce(s.name, '') <> 'Cancelled'
  ), u as (
    select x.*, mu.line_id, mu.base_id, mu.job_type, mu.shunting, mu.client_id, mu.to_place, mu.from_place, mu.job_files
      from units x cross join lateral app.match_units(x.truck_id, x.date, x.date) mu
     where mu.job_id = x.job_id
  ), linked as (
    select l.truck_id, l.unit_date, l.job_id,
           (array_agg(l.level order by case l.level when 'sure' then 0 when 'suggested' then 1 else 2 end))[1] best,
           string_agg(l.ethos_name, ', ' order by l.ethos_name) notes
      from public.ethos_links l
     where l.kind = 'note' and l.job_id is not null and l.state <> 'rejected' and l.level in ('sure', 'suggested', 'check')
     group by 1, 2, 3
  )
  select u.truck_id, k.plate, u.date, u.job_id, u.line_id, u.base_id, u.job_type, u.shunting, c.name,
         coalesce(pf.name, '?') || ' → ' || coalesce(pt.name, '?'), array_to_string(u.job_files, ', '),
         lk.best, lk.notes,
         case
           when lk.best is not null then null
           when u.job_type in ('Standby', 'Yard / Workshop') then 'left_out'
           when exists (
             -- an earlier day of the same trip has a note; every day between is allocated the same way
             select 1 from generate_series(1, 7) g(i)
              where exists (select 1 from linked l2
                              join public.allocation_jobs j2 on j2.id = l2.job_id
                             where l2.truck_id = u.truck_id and l2.unit_date = u.date - g.i
                               and j2.client_id is not distinct from u.client_id and j2.to_place_id is not distinct from u.to_place)
                and not exists (select 1 from generate_series(1, g.i - 1) h(i2)
                                 where not exists (select 1 from public.allocation_trucks a3
                                                     join public.allocation_jobs j3 on j3.id = a3.job_id
                                                    where a3.truck_id = u.truck_id and a3.date = u.date - h.i2 and a3.status = 'active'
                                                      and j3.client_id is not distinct from u.client_id
                                                      and j3.to_place_id is not distinct from u.to_place))
           ) then 'covered'
           when gd.km is not null and gd.km < 5 then 'not_moved'
           when u.date >= v_today - 7 then 'may_come'
           when k.wialon_unit_id is null or gd.km is null then 'no_gps'
           else 'moved_no_note' end,
         gd.km
    from u
    join public.trucks k on k.id = u.truck_id
    left join public.clients c on c.id = u.client_id
    left join public.places pf on pf.id = u.from_place
    left join public.places pt on pt.id = u.to_place
    left join linked lk on lk.truck_id = u.truck_id and lk.unit_date = u.date and lk.job_id = u.job_id
    left join public.gps_daily gd on gd.truck_id = u.truck_id and gd.date = u.date
   order by u.date desc, k.plate;
end
$$;

-- Lines job control can choose for a note: the truck's lines in the week before the note and the day after.
create or replace function public.ethos_link_line_options(p_link uuid)
returns table (line_id uuid, date date, client text, route text, job_files text, job_type text)
language plpgsql stable security definer set search_path = ''
as $$
declare l public.ethos_links;
begin
  perform app.require_job_control();
  select * into l from public.ethos_links where id = p_link;
  return query
  select mu.line_id, mu.date, c.name, coalesce(pf.name, '?') || ' → ' || coalesce(pt.name, '?'), array_to_string(mu.job_files, ', '), mu.job_type
    from app.match_units(l.truck_id, l.rec_date - 7, l.rec_date + 1) mu
    left join public.clients c on c.id = mu.client_id
    left join public.places pf on pf.id = mu.from_place
    left join public.places pt on pt.id = mu.to_place
   order by mu.date desc, c.name;
end
$$;

revoke all on function public.ethos_link_confirm(uuid, uuid, text), public.ethos_link_reject(uuid, text), public.ethos_link_reset(uuid),
  public.ethos_match_now(date, date), public.ethos_link_list(date, date), public.truck_day_match_list(date, date),
  public.ethos_link_line_options(uuid) from public, anon;
grant execute on function public.ethos_link_confirm(uuid, uuid, text), public.ethos_link_reject(uuid, text), public.ethos_link_reset(uuid),
  public.ethos_match_now(date, date), public.ethos_link_list(date, date), public.truck_day_match_list(date, date),
  public.ethos_link_line_options(uuid) to authenticated;
revoke all on function app.ethos_match_compute(date, date), app.ethos_match_apply(date, date, text), app.ethos_match_run(text)
  from public, anon, authenticated;
grant execute on function app.slip_key(text), app.first_word(text), app.match_units(uuid, date, date), app.match_gps(uuid, uuid, date, date),
  app.require_job_control() to authenticated, service_role;

-- ===========================================================================
-- 7. Schedule: after each Ethos copy (it runs at :10 and :40) and every night at 00:50 Nairobi
-- ===========================================================================

-- 20261222130455 job_lines
-- Stage 4: one line per job (built 22/12/2026).
--
-- A job = a Job File (amendments together). Allocated truck-days with no Job File yet are grouped per client
-- ("No Job File yet"). Each job: Allocation -> Trip (shift report) -> Delivery note (with its Stage 3 link) -> Invoice.
--
-- State of a job (one of):
--   to_match       a note is CHECK / SUGGESTED / SURE with GPS against it (not decided), a note of a known truck has no
--                  allocation line, or a truck moved with no note
-- A truck-day with no Job File joins the job of the note linked to it; unlinked ones are grouped per client.
--   invoiced       every active note is billed in Ethos
--   ready          every unbilled active note is SURE and ready (GPS not against it, or confirmed), nothing to match
--   open           anything else (notes may still come, a note on a hired truck, ...)
-- Billed notes never count as "to match". Cancelled notes are counted but never block (unless job control had confirmed
-- the note: then it needs a look).
--
-- One function counts the totals (job_control_totals); the home tile and the Job control page both use it, so their
-- numbers agree. Read only: no tables, nothing written. Job control only (invoices, billing and matching).

-- ===========================================================================
-- 1. Items of every job in a date window (internal)
-- ===========================================================================
create or replace function app.job_line_items(p_from date, p_to date)
returns table (kind text, key text, job_file text, client text, d date, truck_id uuid, plate text, name text,
               level text, why text, status text, trips int, linked boolean, cancelled boolean, billed boolean,
               ready boolean, to_check boolean, no_line boolean, info text)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_job_control();
  return query
  with tdm as (
    -- a truck-day with no Job File joins the job of the note linked to it (the file job control will confirm)
    select t.*, case when coalesce(t.job_files, '') <> '' then app.job_file_base(split_part(t.job_files, ', ', 1))
                     else coalesce(
                       (select app.job_file_base(n.so_name) from public.ethos_links l
                          join public.ethos_delivery_notes n on n.name = l.ethos_name
                         where l.kind = 'note' and l.truck_id = t.truck_id and l.unit_date = t.date and l.job_id = t.job_id
                           and l.state <> 'rejected' and l.level in ('sure', 'suggested', 'check') and n.so_name is not null
                         order by (l.level = 'sure') desc, l.ethos_name limit 1),
                       'none:' || coalesce(t.client, '-')) end k
      from public.truck_day_match_list(p_from, p_to) t
     where t.why is distinct from 'left_out'
  ), units as (
    select 'unit'::text kind, x.k, nullif(split_part(x.job_files, ', ', 1), '') jf, x.client, x.date, x.truck_id, x.plate,
           coalesce(x.job_type, '') || ' · ' || x.route nm, x.level, x.why,
           null::text st,
           (select coalesce(sum(tl.trips), 0)::int from public.trip_lines tl
              join public.allocation_trucks a on a.id = tl.allocation_truck_id
             where a.truck_id = x.truck_id and a.date = x.date and a.job_id = x.job_id and a.status = 'active') trips,
           x.level is not null linked, false, false, false, false, false,
           concat_ws(' · ', nullif(x.job_files, ''), x.notes, case when x.km is not null then round(x.km)::text || ' km' end)
      from tdm x
  ), notes as (
    select n.name, n.docstatus, n.truck_id, n.posting_date, n.so_name, n.status, n.per_billed, n.slip_refs,
           l.level, l.state, l.gps, l.reason, l.truck_id lt, l.unit_date, l.job_id,
           (coalesce(n.per_billed, 0) >= 100
             or exists (select 1 from public.ethos_invoice_items ii join public.ethos_sales_invoices si on si.name = ii.invoice_name
                         where ii.dn_name = n.name and si.docstatus = 1 and not coalesce(si.is_return, false))) billed
      from public.ethos_delivery_notes n
      left join public.ethos_links l on l.kind = 'note' and l.ethos_name = n.name
     where n.posting_date between p_from and p_to and not coalesce(n.is_return, false)
  ), notes_k as (
    select nt.*, coalesce(app.job_file_base(nt.so_name),
                          (select u.k from tdm u where u.truck_id = nt.lt and u.date = nt.unit_date and u.job_id = nt.job_id limit 1),
                          'none:-') k
      from notes nt
  ), note_items as (
    select 'note'::text, nk.k, nk.so_name, null::text, nk.posting_date, nk.truck_id, k.plate, nk.name,
           nk.level, null::text, nk.status, null::int, nk.level in ('sure', 'suggested', 'check'),
           nk.docstatus = 2, nk.billed,
           (nk.level = 'sure' and nk.docstatus <> 2 and nk.state <> 'rejected'
             and (coalesce(nk.gps, '') <> 'disagrees' or nk.state = 'confirmed')),
           (not nk.billed and coalesce(nk.state, 'auto') <> 'rejected'
             and (nk.docstatus <> 2 or nk.state = 'confirmed')   -- cancelled notes don't block, unless job control confirmed one
             and (nk.level = 'check' or (nk.level = 'suggested' and nk.state = 'auto')
                  or (nk.level = 'sure' and nk.gps = 'disagrees' and nk.state = 'auto'))),
           (not nk.billed and nk.docstatus <> 2 and nk.level = 'no_allocation' and nk.truck_id is not null),
           concat_ws(' · ', nullif(nk.slip_refs, ''), nk.reason, case when nk.state <> 'auto' then nk.state end)
      from notes_k nk left join public.trucks k on k.id = nk.truck_id
  ), trip_items as (
    select 'trip'::text, nk.k, tr.so_name, null::text, (tr.departure_time at time zone 'Africa/Nairobi')::date, tr.truck_id, k.plate,
           tr.name, null::text, null::text, tr.status, null::int, false, tr.docstatus = 2, false, false, false, false,
           'note ' || nk.name
      from notes_k nk
      join public.ethos_delivery_trips tr on tr.dn_name = nk.name
      left join public.trucks k on k.id = tr.truck_id
  ), keys as (
    select distinct u.k from units u union select distinct nk.k from notes_k nk
  ), inv as (
    select distinct on (ky.k, si.name) ky.k, si.name, si.posting_date, si.status, si.customer_name
      from keys ky
      join public.ethos_sales_invoices si
        on si.docstatus = 1 and not coalesce(si.is_return, false)
       and (app.job_file_base(si.so_name) = ky.k
            or exists (select 1 from public.ethos_invoice_items ii join notes_k nk on nk.name = ii.dn_name
                        where ii.invoice_name = si.name and nk.k = ky.k))
  ), inv_items as (
    select 'invoice'::text, i.k, null::text, null::text, i.posting_date, null::uuid, null::text, i.name, null::text, null::text,
           i.status, null::int, false, false, true, false, false, false, i.customer_name
      from inv i
  )
  select * from units
  union all select * from note_items
  union all select * from trip_items
  union all select * from inv_items;
end
$$;

-- ===========================================================================
-- 2. One line per job
-- ===========================================================================
create or replace function public.job_lines(p_from date, p_to date)
returns table (key text, job_file text, client text, payer text, so_status text, so_billed numeric, first_date date, last_date date,
               truck_days int, trips int, moved_no_note int, days_no_file int, notes int, notes_cancelled int, notes_billed int,
               notes_ready int, notes_to_check int, notes_no_line int, invoices text, state text)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_job_control();
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 62 then
    raise exception 'Choose up to 62 days.' using errcode = '22023';
  end if;
  return query
  with it as (select * from app.job_line_items(p_from, p_to)),
  agg as (
    select i.key k,
           count(*) filter (where i.kind = 'unit')::int td,
           coalesce(sum(i.trips) filter (where i.kind = 'unit'), 0)::int tp,
           count(*) filter (where i.kind = 'unit' and i.why = 'moved_no_note')::int mnn,
           count(*) filter (where i.kind = 'unit' and i.job_file is null)::int dnf,
           count(*) filter (where i.kind = 'note')::int nn,
           count(*) filter (where i.kind = 'note' and i.cancelled)::int nc,
           count(*) filter (where i.kind = 'note' and i.billed and not i.cancelled)::int nb,
           count(*) filter (where i.kind = 'note' and i.ready and not i.billed)::int nr,
           count(*) filter (where i.kind = 'note' and i.to_check)::int nt,
           count(*) filter (where i.kind = 'note' and i.no_line)::int nl,
           string_agg(i.name, ', ' order by i.name) filter (where i.kind = 'invoice') iv,
           min(i.d) filter (where i.kind in ('unit', 'note')) d1, max(i.d) filter (where i.kind in ('unit', 'note')) d2,
           max(i.client) filter (where i.kind = 'unit') ucl
      from it i group by i.key
  )
  select a.k,
         case when a.k like 'none:%' then null else a.k end,
         coalesce((select c.name from public.clients c where c.id = (app.file_owner_clients(a.k))[1]), a.ucl,
                  case when a.k like 'none:%' then nullif(substr(a.k, 6), '-') end, nullif(trim(so.consignee), ''), so.customer_name),
         so.customer_name, so.status, so.per_billed, a.d1, a.d2,
         a.td, a.tp, a.mnn, a.dnf, a.nn, a.nc, a.nb, a.nr, a.nt, a.nl, a.iv,
         case
           when a.nt > 0 or a.nl > 0 or a.mnn > 0 then 'to_match'
           when a.nn - a.nc > 0 and a.nb = a.nn - a.nc then 'invoiced'
           when a.nn - a.nc - a.nb > 0 and a.nr = a.nn - a.nc - a.nb then 'ready'
           else 'open' end
    from agg a
    left join lateral (select o.customer_name, o.consignee, o.status, o.per_billed from public.ethos_sales_orders o
                        where app.job_file_base(o.name) = a.k order by (o.docstatus = 2), o.name desc limit 1) so on true
   order by a.d2 desc nulls last, a.k;
end
$$;

-- The items of one job (for the line opened on the screen).
create or replace function public.job_line_detail(p_key text, p_from date, p_to date)
returns table (kind text, d date, plate text, name text, level text, why text, status text, trips int,
               cancelled boolean, billed boolean, ready boolean, to_check boolean, no_line boolean, info text)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app.require_job_control();
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 62 then
    raise exception 'Choose up to 62 days.' using errcode = '22023';
  end if;
  return query
  select i.kind, i.d, i.plate, i.name, i.level, i.why, i.status, i.trips, i.cancelled, i.billed, i.ready, i.to_check, i.no_line, i.info
    from app.job_line_items(p_from, p_to) i
   where i.key = p_key
   order by case i.kind when 'unit' then 0 when 'note' then 1 when 'trip' then 2 else 3 end, i.d, i.plate, i.name;
end
$$;

-- ===========================================================================
-- 3. Totals: the home tile and the Job control page both read these
-- ===========================================================================
create or replace function public.job_control_totals(p_from date, p_to date)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare r jsonb;
begin
  perform app.require_job_control();
  select jsonb_build_object(
           'from', p_from, 'to', p_to,
           'jobs', count(*),
           'to_match', count(*) filter (where j.state = 'to_match'),
           'ready', count(*) filter (where j.state = 'ready'),
           'invoiced', count(*) filter (where j.state = 'invoiced'),
           'open', count(*) filter (where j.state = 'open'),
           'notes_ready', coalesce(sum(j.notes_ready), 0),
           'notes_to_check', coalesce(sum(j.notes_to_check), 0),
           'moved_no_note', coalesce(sum(j.moved_no_note), 0))
    into r
    from public.job_lines(p_from, p_to) j;
  return r;
end
$$;

revoke all on function app.job_line_items(date, date) from public, anon, authenticated;
revoke all on function public.job_lines(date, date), public.job_line_detail(text, date, date), public.job_control_totals(date, date)
  from public, anon;
grant execute on function public.job_lines(date, date), public.job_line_detail(text, date, date), public.job_control_totals(date, date)
  to authenticated;

revoke execute on all functions in schema public from public, anon;
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
alter default privileges in schema public revoke execute on functions from public;
