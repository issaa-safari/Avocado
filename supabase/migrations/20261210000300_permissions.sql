-- Per-user permissions instead of fixed roles. An admin ticks what each person may do, and which bases.
--
--   profiles.permissions  allocation.view, allocation.edit, shift.enter, shift.close, shift.reopen, reports,
--                         dashboard, history, master_data, users, any_date
--   profiles.bases        the bases they work on (or all_bases)
--   profiles.role         now only the preset the user was set up from (Admin, Manager, Dispatcher,
--                         Shift clerk); null = custom. A profile inserted with a role and no permissions
--                         gets that preset's permissions and bases.
--   any_date              without it, people work on yesterday .. tomorrow and read from yesterday on.
--   dashboard / history   read any date.
--   bases                 what they may change and report on. Everyone still sees today's work of every
--                         base (the fleet is shared: "Change of plan? ... Move it?").
-- The helper functions the security rules use (is_admin, can_write_allocations, ...) now check
-- permissions, so every existing rule keeps holding.

alter table public.profiles drop constraint staff_have_base;
alter table public.profiles alter column role drop not null;
alter table public.profiles
  add column permissions text[],
  add column bases       text[] not null default '{}',
  add column all_bases   boolean not null default false;

create or replace function app.all_permissions() returns text[]
language sql immutable set search_path = ''
as $$
  select array['allocation.view', 'allocation.edit', 'shift.enter', 'shift.close', 'shift.reopen', 'reports',
               'dashboard', 'history', 'master_data', 'users', 'any_date']
$$;

create or replace function app.role_preset(p_role public.app_role) returns text[]
language sql immutable set search_path = ''
as $$
  select case p_role
    when 'admin' then app.all_permissions()
    when 'manager' then array['allocation.view', 'reports', 'dashboard', 'history']
    when 'dispatcher' then array['allocation.view', 'allocation.edit', 'shift.enter', 'shift.close', 'shift.reopen', 'reports']
    when 'clerk' then array['shift.enter', 'shift.close', 'reports']
    else '{}'::text[] end
$$;

update public.profiles p
   set permissions = app.role_preset(p.role),
       all_bases = p.role in ('admin', 'manager'),
       bases = case when p.base_id is not null then array[p.base_id] else '{}' end
 where true;
alter table public.profiles alter column permissions set not null;
alter table public.profiles alter column permissions set default '{}';
alter table public.profiles add constraint permissions_known check (permissions <@ app.all_permissions());

-- Presets for profiles created with a role only (scripts, tests); bases checked; base_id = home base.
create or replace function app.profile_permissions() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' and (new.permissions is null or new.permissions = '{}') and new.role is not null then
    new.permissions := app.role_preset(new.role);
    if new.role in ('admin', 'manager') then
      new.all_bases := true;
    elsif new.bases = '{}' and new.base_id is not null then
      new.bases := array[new.base_id];
    end if;
  end if;
  new.permissions := coalesce(new.permissions, '{}');
  select coalesce(array_agg(distinct x order by x), '{}') into new.permissions from unnest(new.permissions) x;
  if exists (select 1 from unnest(new.bases) b where not exists (select 1 from public.bases w where w.id = b)) then
    raise exception 'Unknown base.' using errcode = '23503';
  end if;
  if not new.all_bases and (new.base_id is null or not new.base_id = any (new.bases)) then
    new.base_id := new.bases[1];
  end if;
  return new;
end
$$;
create trigger profile_permissions before insert or update of permissions, bases, all_bases, base_id, role
  on public.profiles for each row execute function app.profile_permissions();

-- ---------------------------------------------------------------------------
-- What the logged-in user may do
-- ---------------------------------------------------------------------------
create or replace function app.has_perm(p_perm text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((select p_perm = any (p.permissions) from public.profiles p where p.id = auth.uid() and p.active), false)
$$;

create or replace function app.base_ok(p_base text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((select p.all_bases or p_base = any (p.bases) from public.profiles p where p.id = auth.uid() and p.active), false)
$$;

create or replace function app.is_active_user() returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.profiles p where p.id = auth.uid() and p.active) $$;

-- Users permission: manage users and bases (and everything the old admin role could).
create or replace function app.is_admin() returns boolean
language sql stable security definer set search_path = ''
as $$ select app.has_perm('users') $$;

-- read all history: users, dashboard or history permission
create or replace function app.can_read_all() returns boolean
language sql stable security definer set search_path = ''
as $$ select app.has_perm('users') or app.has_perm('dashboard') or app.has_perm('history') $$;

-- enters work (may add trucks, drivers ... while doing it)
create or replace function app.is_staff() returns boolean
language sql stable security definer set search_path = ''
as $$ select app.has_perm('allocation.edit') or app.has_perm('shift.enter') $$;

create or replace function app.write_date_ok(p_date date) returns boolean
language sql stable security definer set search_path = ''
as $$ select app.has_perm('any_date') or app.staff_can_write_date(p_date) $$;

create or replace function app.can_write_allocations(p_base text, p_date date) returns boolean
language sql stable security definer set search_path = ''
as $$ select app.has_perm('allocation.edit') and app.base_ok(p_base) and app.write_date_ok(p_date) $$;

create or replace function app.can_write_shift(p_base text, p_date date) returns boolean
language sql stable security definer set search_path = ''
as $$ select app.has_perm('shift.enter') and app.base_ok(p_base) and app.write_date_ok(p_date) $$;

create or replace function app.can_close_shift(p_base text, p_date date) returns boolean
language sql stable security definer set search_path = ''
as $$ select app.has_perm('shift.close') and app.base_ok(p_base) and app.write_date_ok(p_date) $$;

create or replace function app.can_reopen_shift(p_base text, p_date date) returns boolean
language sql stable security definer set search_path = ''
as $$ select app.has_perm('shift.reopen') and app.base_ok(p_base) and app.write_date_ok(p_date) $$;

-- Dates anyone may read: from yesterday on; any date with Any date, Dashboard, History or Users.
create or replace function app.can_read_date(p_date date) returns boolean
language sql stable security definer set search_path = ''
as $$
  select app.is_active_user()
     and (app.has_perm('any_date') or app.can_read_all() or app.staff_can_read_date(p_date))
$$;

create or replace function app.require_read_all() returns void
language plpgsql stable set search_path = ''
as $$
begin
  if not (app.has_perm('dashboard') or app.has_perm('users')) then
    raise exception 'You don''t have the Dashboard permission.' using errcode = '42501';
  end if;
end
$$;

-- Master data: the Master data permission edits; others' additions are marked for checking.
create or replace function app.master_before_insert() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is not null then
    new.created_by := auth.uid();          -- clients cannot claim another author
    if not app.has_perm('master_data') then
      new.added_by_staff := true;
    end if;
  end if;
  return new;
end
$$;

grant execute on all functions in schema app to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Policies: master data follows Master data; reports follow Reports and the user's bases.
-- (Reads keep using can_read_date.)
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['clients', 'places', 'job_types', 'cargo_types', 'statuses', 'trailers', 'drivers', 'trucks']
  loop
    execute format('drop policy %I on public.%I', t || '_admin', t);
    execute format('create policy %I on public.%I for all to authenticated
                    using ((select app.has_perm(''master_data''))) with check ((select app.has_perm(''master_data'')))',
                   t || '_admin', t);
  end loop;
end
$$;

drop policy reports_insert on public.reports;
create policy reports_insert on public.reports for insert to authenticated
  with check (app.has_perm('reports') and app.base_ok(base_id) and app.can_read_date(date)
              and (date <= app.today() + 1 or app.has_perm('any_date')));

-- Close shift needs the Close permission; reopen the Reopen permission.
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
  if not app.can_close_shift(p_base, p_date) then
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

create or replace function public.reopen_shift(p_date date, p_base text, p_shift text, p_reason text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
begin
  -- the Reopen permission for this base (yesterday .. tomorrow, or any date)
  if not app.can_reopen_shift(p_base, p_date) then
    return jsonb_build_object('ok', false, 'error', 'You don''t have permission to reopen shift reports for this base.');
  end if;
  if nullif(trim(p_reason), '') is null then
    return jsonb_build_object('ok', false, 'error', 'Say why it is being reopened.');
  end if;
  update public.shift_reports r
     set closed_at = null, closed_by = null, closed_by_name = null, reopened_at = now(), reopened_by = auth.uid(),
         reopened_by_name = (select p.full_name from public.profiles p where p.id = auth.uid()), reopen_reason = trim(p_reason)
   where r.date = p_date and r.shift = p_shift and r.base_id = p_base and r.closed_at is not null
  returning r.id into v_id;
  if v_id is null then
    return jsonb_build_object('ok', false, 'error', 'This shift report isn''t closed.');
  end if;
  return jsonb_build_object('ok', true);
end
$$;

-- Merging duplicates needs the Master data permission.
create or replace function public.merge_master(p_kind text, p_from uuid, p_into uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_table text;
  v_moved int := 0;
  n int;
  v_clash text;
begin
  if not app.has_perm('master_data') then
    return jsonb_build_object('ok', false, 'error', 'You don''t have the Master data permission.');
  end if;
  v_table := case p_kind
    when 'truck' then 'trucks' when 'trailer' then 'trailers' when 'driver' then 'drivers'
    when 'client' then 'clients' when 'place' then 'places' when 'cargo_type' then 'cargo_types' end;
  if v_table is null then
    return jsonb_build_object('ok', false, 'error', 'Unknown list.');
  end if;
  if p_from is null or p_into is null or p_from = p_into then
    return jsonb_build_object('ok', false, 'error', 'Choose two different values.');
  end if;
  execute format('select count(*) from public.%I where id in ($1, $2) and merged_into_id is null', v_table)
    into n using p_from, p_into;
  if n <> 2 then
    return jsonb_build_object('ok', false, 'error', 'One of them was already merged or deleted. Reload the page.');
  end if;

  -- trucks / drivers / trailers: both on an active allocation the same day can't become one
  if p_kind in ('truck', 'driver', 'trailer') then
    execute format(
      'select string_agg(distinct to_char(a.date, ''DD/MM/YYYY''), '', '')
         from public.allocation_trucks a join public.allocation_trucks b
           on a.date = b.date and a.status = ''active'' and b.status = ''active''
        where a.%1$I = $1 and b.%1$I = $2',
      p_kind || '_id') into v_clash using p_from, p_into;
    if v_clash is not null then
      return jsonb_build_object('ok', false, 'error',
        'Both are on the allocation on ' || v_clash || '. Fix those days first, then merge.');
    end if;
  end if;

  if p_kind = 'truck' then
    update public.allocation_trucks set truck_id = p_into where truck_id = p_from;
    get diagnostics n = row_count; v_moved := v_moved + n;
    update public.trip_lines set truck_id = p_into where truck_id = p_from;
    get diagnostics n = row_count; v_moved := v_moved + n;
    update public.trucks k set
      usual_driver_id = coalesce(k.usual_driver_id, f.usual_driver_id),
      usual_trailer_id = coalesce(k.usual_trailer_id, f.usual_trailer_id)
      from public.trucks f where f.id = p_from and k.id = p_into;
  elsif p_kind = 'driver' then
    update public.allocation_trucks set driver_id = p_into where driver_id = p_from;
    get diagnostics n = row_count; v_moved := v_moved + n;
    update public.trucks set usual_driver_id = p_into where usual_driver_id = p_from;
    get diagnostics n = row_count; v_moved := v_moved + n;
  elsif p_kind = 'trailer' then
    update public.allocation_trucks set trailer_id = p_into where trailer_id = p_from;
    get diagnostics n = row_count; v_moved := v_moved + n;
    update public.trucks set usual_trailer_id = p_into where usual_trailer_id = p_from;
    get diagnostics n = row_count; v_moved := v_moved + n;
  elsif p_kind = 'client' then
    update public.allocation_jobs set client_id = p_into where client_id = p_from;
    get diagnostics n = row_count; v_moved := v_moved + n;
  elsif p_kind = 'place' then
    update public.allocation_jobs set from_place_id = p_into where from_place_id = p_from;
    get diagnostics n = row_count; v_moved := v_moved + n;
    update public.allocation_jobs set to_place_id = p_into where to_place_id = p_from;
    get diagnostics n = row_count; v_moved := v_moved + n;
  elsif p_kind = 'cargo_type' then
    update public.allocation_jobs set cargo_type_id = p_into where cargo_type_id = p_from;
    get diagnostics n = row_count; v_moved := v_moved + n;
  end if;

  -- anything merged into the duplicate earlier now points at the kept value
  execute format('update public.%I set merged_into_id = $2 where merged_into_id = $1', v_table) using p_from, p_into;
  execute format('update public.%I set merged_into_id = $2, active = false, added_by_staff = false where id = $1', v_table)
    using p_from, p_into;
  return jsonb_build_object('ok', true, 'moved', v_moved);
exception when unique_violation then
  return jsonb_build_object('ok', false, 'error', 'Both are used on the same day somewhere. Fix that day first, then merge.');
end
$$;
