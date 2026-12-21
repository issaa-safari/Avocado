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
