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
