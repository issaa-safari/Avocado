-- Shift report test data for local end-to-end runs (LOCAL ONLY). Load after fixtures.sql. Idempotent.
-- Today in Mombasa: MSC containers PORT → BERTH 11 (KDX563S, KDX572R) and fertilizer (KDA300F).
-- History: gate pass 7276 used last week on KDV655V; container MSCU1234567 on KDX563S in last night's 3rd shift (MSC).
insert into public.trucks (plate, base_id, type) values ('KDA300F', 'mombasa', 'flatbed'), ('KDA301F', 'mombasa', 'flatbed') on conflict do nothing;

delete from public.trip_lines where dn_or_gate_pass in ('7276', '7401', '7402', '7403', '7404')
   or date >= (now() at time zone 'Africa/Nairobi')::date - 1;
delete from public.shift_reports where base_id = 'mombasa' and date >= (now() at time zone 'Africa/Nairobi')::date - 1;
delete from public.allocation_jobs where base_id = 'mombasa' and date >= (now() at time zone 'Africa/Nairobi')::date - 1;

do $$
declare
  d date := (now() at time zone 'Africa/Nairobi')::date;
  j uuid;
  a uuid;
  r uuid;
begin
  -- today: containers job
  insert into public.allocation_jobs (date, base_id, job_type_id, client_id, vessel, cargo_type_id, from_place_id, to_place_id)
  values (d, 'mombasa',
          (select id from public.job_types where name = 'Container Shunting'),
          (select id from public.clients where name = 'MSC'), 'MSC ANNA',
          (select id from public.cargo_types where name = 'Containers'),
          (select id from public.places where name = 'PORT'),
          (select id from public.places where name = 'BERTH 11'))
  returning id into j;
  insert into public.allocation_trucks (job_id, truck_id, driver_id, trailer_id)
  values (j, (select id from public.trucks where plate = 'KDX563S'),
             (select id from public.drivers where full_name = 'Peter Otieno' limit 1),
             (select id from public.trailers where plate = 'ZJ3202')),
         (j, (select id from public.trucks where plate = 'KDX572R'),
             (select id from public.drivers where full_name = 'John Kamau' limit 1), null);
  -- today: fertilizer job
  insert into public.allocation_jobs (date, base_id, job_type_id, client_id, cargo_type_id, from_place_id, to_place_id)
  values (d, 'mombasa',
          (select id from public.job_types where name = 'Fertilizer Shunting'),
          (select id from public.clients where name = 'MAISHA MINERAL FERTILIZER'),
          (select id from public.cargo_types where name = 'Fertilizer (Urea)'),
          (select id from public.places where name = 'PORT'),
          (select id from public.places where name = 'SHED 6'))
  returning id into j;
  insert into public.allocation_trucks (job_id, truck_id, driver_id)
  values (j, (select id from public.trucks where plate = 'KDA300F'), (select id from public.drivers where full_name = 'Ali Hassan' limit 1));

  -- yesterday's 3rd shift: KDX563S carried MSCU1234567 for MSC
  insert into public.allocation_jobs (date, base_id, client_id) values (d - 1, 'mombasa', (select id from public.clients where name = 'MSC'))
  returning id into j;
  insert into public.allocation_trucks (job_id, truck_id) values (j, (select id from public.trucks where plate = 'KDX563S'))
  returning id into a;
  insert into public.shift_reports (date, shift, base_id) values (d - 1, '3rd', 'mombasa')
  on conflict (date, shift, base_id) do update set shift = excluded.shift returning id into r;
  insert into public.trip_lines (shift_report_id, truck_id, allocation_truck_id, trips, units, unit_type, container_no)
  values (r, (select id from public.trucks where plate = 'KDX563S'), a, 1, 1, 'containers', 'MSCU1234567');

  -- last week: gate pass 7276 on KDV655V (Mombasa; shift reports are only for Mombasa shunting)
  delete from public.trip_lines where dn_or_gate_pass = '7276';
  insert into public.shift_reports (date, shift, base_id) values (d - 7, '1st', 'mombasa')
  on conflict (date, shift, base_id) do update set shift = excluded.shift returning id into r;
  insert into public.trip_lines (shift_report_id, truck_id, trips, dn_or_gate_pass)
  values (r, (select id from public.trucks where plate = 'KDV655V'), 1, '7276');
end
$$;
