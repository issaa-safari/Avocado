-- Stage 3A: payer and cargo owner of a Job File (built 21/12/2026).
--
-- Ethos has two names on every order: the customer (who pays) and the consignee (who receives). Until now
-- a file belonged to every client either name was linked to, so a file could have two owners.
--
--  1. ONE cargo owner per Job File, in this order:
--       a. set by job control for this file (job_file_owners), else
--       b. the customer, if its spelling is linked to a client, else
--       c. the consignee, if its spelling is linked to a client, else
--       d. not known (flagged to job control, as before).
--     The customer comes first because when a real client pays, it is that client's cargo. When the
--     customer is your own account, an agent, a haulier or a bank ("Not a cargo owner"), the consignee
--     is the owner. The payer is always the customer and is not changed here.
--  2. job_file_owners: job control sets the owner of one Job File when the rule is wrong. Kept with who,
--     when and why; the rule never overwrites it. Amended files (-1, -2) share it. Audited.
--  3. Spellings of the same company follow each other: a spelling that differs only by an Ethos account
--     ending (" - 1", " - USD", " USD", " KES AC", " USD AC") takes the decision of the spelling without
--     it, when that is the only decision for the company. client_ethos_names.auto_from says which one;
--     undoing or changing that spelling changes its followers too. Any follower can still be changed.
--  4. map_ethos_name_new_client(): add an Ethos company as a new client and link the spelling, in one step.
--  5. job_file_owner_list(): Job Files with their payer, consignee, owner and why (job control only).
-- Nothing is deleted. Existing decisions and allocations are not changed. No Ethos writes.

-- ===========================================================================
-- 1. Company key without Ethos account endings
-- ===========================================================================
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

-- Pending spellings take the decision of the same company, when people decided it one way only.
-- Followers of a spelling that changed take its new decision. Returns how many rows changed.
create or replace function app.link_name_variants(p_source text) returns int
language plpgsql security definer set search_path = ''
as $$
declare n int; m int;
begin
  -- followers of a person's decision stay in step with it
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

-- ===========================================================================
-- 2. Owner set by job control for one Job File
-- ===========================================================================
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

-- ===========================================================================
-- 3. The rule (same name and result type as before, so every caller follows it)
-- ===========================================================================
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

-- Clients of a truck's day (Stage 1B): the job's client, or its Job File's owner by the same rule.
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

-- ===========================================================================
-- 4. Decisions on spellings: followers, and "add as a new client"
-- ===========================================================================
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

-- Add an Ethos company as a client (or use the client with the same name) and link the spelling to it.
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

-- ===========================================================================
-- 5. Job control: owner of each Job File, and setting it
-- ===========================================================================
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

-- Open Job Files and files on allocations in the last 30 days (newest version of each).
-- state: set_by_staff | check (customer and consignee are different clients, or trucks were allocated to
-- another client) | not_known | ok. Names only: no billing.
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

-- ===========================================================================
-- 6. Spellings already waiting that differ only by an account ending follow a decided one
-- ===========================================================================
select app.link_name_variants(s) from (select distinct source_system s from public.client_ethos_names) x;
