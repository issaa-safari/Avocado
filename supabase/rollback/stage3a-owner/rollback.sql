-- Rollback of Stage 3A (20261226000100_cargo_owner). Run in one transaction:
--   psql "$DB" -v ON_ERROR_STOP=1 --single-transaction -f supabase/rollback/stage3a-owner/rollback.sql
-- Nothing is deleted: owners set by job control move to the schema rollback_stage3a with their rows, and the
-- "followed spelling" marker of each spelling is copied there before the column is removed. Every spelling
-- keeps its decision. Clients added with "New client" stay (they are ordinary clients).
-- The owner rule goes back to Stage 2 (customer or consignee, both count). Then deploy the Stage 2C app.

create schema rollback_stage3a;
revoke all on schema rollback_stage3a from public, anon, authenticated;

create table rollback_stage3a.client_ethos_names_auto_from as
  select id, auto_from from public.client_ethos_names where auto_from is not null;

drop policy job_file_owners_read on public.job_file_owners;
drop trigger audit on public.job_file_owners;
alter table public.job_file_owners set schema rollback_stage3a;

drop trigger follow_variants on public.client_ethos_names;
drop function app.client_ethos_names_follow();
drop function public.job_file_owner_list();
drop function public.set_job_file_owner(text, uuid, text);
drop function public.map_ethos_name_new_client(uuid, text);

-- the Stage 1A decision function (before followers)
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

drop function app.link_name_variants(text);
alter table public.client_ethos_names drop column auto_from;
drop function app.name_base_key(text);

-- the Stage 2 owner rule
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
comment on function app.file_owner_clients(text) is null;

-- the Stage 1B clients of a truck's day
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
