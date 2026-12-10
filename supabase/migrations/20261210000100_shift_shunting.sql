-- Shift reports are only for shunting, and only at bases that work in shifts (Mombasa).
--
--   bases.has_shifts       Mombasa: yes. Nairobi / Naivasha send loading and transport updates, not shift reports.
--   job type "Packages Shunting" (National Cement packages, Autoports CFS -> Kyoga) counts as shunting.
--   Close shift only waits for trucks on shunting jobs; transport, yard and standby trucks are not on the shift report.

alter table public.bases add column has_shifts boolean not null default false;
update public.bases set has_shifts = true where id = 'mombasa';

insert into public.job_types (name, is_shunting, sort_order)
select 'Packages Shunting', true, 5
where not exists (select 1 from public.job_types where lower(name) = 'packages shunting');

create or replace function app.base_has_shifts(p_base text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((select b.has_shifts from public.bases b where b.id = p_base), false)
$$;
revoke all on function app.base_has_shifts(text) from public;
grant execute on function app.base_has_shifts(text) to authenticated;

-- No shift report at a base without shifts (save_trip_lines and close_shift create one).
create or replace function app.shift_base_check() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if not app.base_has_shifts(new.base_id) then
    raise exception 'Shift reports are only for Mombasa shunting.' using errcode = '22023';
  end if;
  return new;
end
$$;
create trigger shift_base_check before insert or update of base_id on public.shift_reports
  for each row execute function app.shift_base_check();

-- Trucks on shunting jobs of that day and base with no line in this shift yet.
create or replace function app.unreported_trucks(p_date date, p_base text, p_shift text) returns text[]
language sql stable security definer set search_path = ''
as $$
  select coalesce(array_agg(k.plate order by k.plate), '{}')
  from public.allocation_trucks a
  join public.allocation_jobs j on j.id = a.job_id
  join public.job_types jt on jt.id = j.job_type_id and jt.is_shunting
  join public.trucks k on k.id = a.truck_id
  left join public.statuses s on s.id = j.status_id
  where a.date = p_date and a.base_id = p_base and a.status = 'active' and coalesce(s.name, '') <> 'Cancelled'
    and not exists (select 1 from public.trip_lines t
                     where t.truck_id = a.truck_id and t.date = p_date and t.base_id = p_base and t.shift = p_shift)
$$;

create or replace function public.close_shift(p_date date, p_base text, p_shift text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_missing text[];
  v_id      uuid;
begin
  if not app.base_has_shifts(p_base) then
    return jsonb_build_object('ok', false, 'error', 'Shift reports are only for Mombasa shunting.');
  end if;
  if not app.can_write_shift(p_base, p_date) then
    return jsonb_build_object('ok', false, 'error', 'You can''t close shift reports for this base on this date.');
  end if;
  if p_shift is null or p_shift not in ('1st', '2nd', '3rd', 'Day', 'Night') then
    return jsonb_build_object('ok', false, 'error', 'Choose the shift.');
  end if;
  v_missing := app.unreported_trucks(p_date, p_base, p_shift);
  if cardinality(v_missing) > 0 then
    return jsonb_build_object('ok', false, 'missing', to_jsonb(v_missing),
      'error', 'Report these trucks first, or mark them NIL: ' || array_to_string(v_missing, ', ') || '.');
  end if;
  insert into public.shift_reports (date, shift, base_id) values (p_date, p_shift, p_base)
  on conflict (date, shift, base_id) do nothing;
  update public.shift_reports r set closed_at = now(), closed_by = auth.uid(),
         closed_by_name = (select p.full_name from public.profiles p where p.id = auth.uid())
   where r.date = p_date and r.shift = p_shift and r.base_id = p_base and r.closed_at is null
  returning r.id into v_id;
  return jsonb_build_object('ok', true, 'already', v_id is null);
end
$$;
