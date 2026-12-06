-- Small test fleet for local end-to-end runs (LOCAL ONLY). Idempotent.
insert into public.drivers (full_name, base_id)
select v, 'mombasa' from (values ('Peter Otieno'), ('John Kamau'), ('Ali Hassan')) d(v)
where not exists (select 1 from public.drivers x where x.full_name = d.v);
insert into public.trailers (plate) values ('ZJ3202'), ('ZF1001') on conflict do nothing;
insert into public.trucks (plate, base_id, type) values
  ('KDX563S', 'mombasa', 'flatbed'), ('KDX572R', 'mombasa', 'flatbed'),
  ('KDX566S', 'mombasa', 'coil_carrier'), ('KDV655V', 'nairobi', 'flatbed')
on conflict do nothing;
update public.trucks set usual_driver_id = (select id from public.drivers where full_name = 'Peter Otieno' limit 1),
                         usual_trailer_id = (select id from public.trailers where plate = 'ZJ3202')
 where plate = 'KDX563S';
-- start each run with an empty allocation (and shift reports) for today
delete from public.trip_lines where date = (now() at time zone 'Africa/Nairobi')::date;
delete from public.shift_reports where date = (now() at time zone 'Africa/Nairobi')::date;
-- no PDF shared yet today (for the 'changed after sharing' box)
delete from public.reports where kind = 'allocation' and date = (now() at time zone 'Africa/Nairobi')::date;
delete from public.allocation_saves where date = (now() at time zone 'Africa/Nairobi')::date;
delete from public.allocation_jobs where date = (now() at time zone 'Africa/Nairobi')::date;
-- KDX566S is already on Nairobi's list today (for the cross-base "change of plan" check)
with j as (
  insert into public.allocation_jobs (date, base_id, job_type_id, client_id, to_place_id)
  values ((now() at time zone 'Africa/Nairobi')::date, 'nairobi',
          (select id from public.job_types where name = 'Transport / Delivery'),
          (select id from public.clients where name = 'NFT'),
          (select id from public.places where name = 'MAVUNO'))
  returning id
)
insert into public.allocation_trucks (job_id, truck_id) select j.id, (select id from public.trucks where plate = 'KDX566S') from j;
