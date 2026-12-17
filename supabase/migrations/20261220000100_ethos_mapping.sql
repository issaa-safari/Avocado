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
