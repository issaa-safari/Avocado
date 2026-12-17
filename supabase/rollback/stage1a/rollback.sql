-- Rollback for Stage 1A (20261220000100_ethos_mapping.sql). Run as one transaction.
-- Keeps every row people saved: the mapping tables move to schema rollback_stage1a (out of the
-- app's reach, nothing deleted). Drivers and trailers imported from Ethos stay. The source_system
-- columns stay (they only hold 'ethos-apft'). Stops, changing nothing, if any allocation holds an
-- amended Job File, because the old check would refuse it.
begin;

do $$
declare v text;
begin
  select string_agg(distinct job_file, ', ') into v from public.allocation_trucks where job_file ~ '^[A-Z]{2,5}-[A-Z]{2,5}-\d{4}-\d{3,6}-\d{1,3}$';
  if v is not null then
    raise exception 'Rollback stopped: allocations use amended Job Files (%). Decide what to do with them first.', v;
  end if;
end
$$;

-- 1. The old set_job_file (from 20261216000300) and the old check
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

alter table public.allocation_trucks drop constraint allocation_trucks_job_file_check;
alter table public.allocation_trucks add constraint allocation_trucks_job_file_check
  check (job_file ~ '^[A-Z]{2,5}-[A-Z]{2,5}-\d{4}-\d{3,6}$');

-- 2. Functions added by Stage 1A
drop function public.client_ethos_name_list();
drop function public.ethos_driver_list();
drop function public.ethos_trailer_list();
drop function public.map_ethos_name(uuid, text, uuid);
drop function public.link_ethos_driver(text, uuid, text, text);
drop function public.import_ethos_driver(text, text, text, text, text);
drop function public.link_ethos_trailer(text, uuid, text);
drop function public.import_ethos_trailer(text, text);
drop trigger client_ethos_names on public.ethos_sales_orders;
drop trigger client_ethos_names on public.ethos_delivery_notes;
drop function app.ethos_note_client_names();
drop function app.job_file_current(text);
drop function app.job_file_base(text);
drop function app.require_master_data();
-- app.name_key stays: the kept spelling table uses it.

-- 3. Mapping tables: kept, moved out of the app's reach
create schema if not exists rollback_stage1a;
revoke all on schema rollback_stage1a from public, anon, authenticated;
alter table public.client_ethos_names set schema rollback_stage1a;
alter table public.driver_ethos_ids  set schema rollback_stage1a;
alter table public.trailer_ethos_ids set schema rollback_stage1a;

commit;
