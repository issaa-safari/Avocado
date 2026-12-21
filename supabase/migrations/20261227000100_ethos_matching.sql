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
do $$
begin
  if exists (select from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('ethos-match', '15,45 * * * *', $c$select app.ethos_match_run('changed')$c$);
    perform cron.schedule('ethos-match-night', '50 21 * * *', $c$select app.ethos_match_run('full')$c$);
  end if;
end
$$;
