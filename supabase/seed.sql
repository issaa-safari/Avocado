-- Reference data. Safe to run more than once (on conflict do nothing).
-- Trucks, trailers and drivers come from the Google Sheet import (Phase 6).

insert into public.bases (id, name, sort_order, has_shifts) values
  ('mombasa',  'Mombasa',  1, true),   -- shift reports: Mombasa shunting only
  ('nairobi',  'Nairobi',  2, false),
  ('naivasha', 'Naivasha', 3, false)
on conflict do nothing;

insert into public.job_types (name, is_shunting, sort_order) values
  ('Transport / Delivery', false, 1),
  ('Container Shunting',   true,  2),
  ('Coil Shunting',        true,  3),
  ('Fertilizer Shunting',  true,  4),
  ('Billets Shunting',     true,  5),
  ('Rescue / Recovery',    false, 6),
  ('Yard / Workshop',      false, 7),
  ('Standby',              false, 8)
on conflict do nothing;

insert into public.cargo_types (name, default_unit_type, sort_order) values
  ('Containers',        'containers', 1),
  ('Coils',             'coils',      2),
  ('Fertilizer (Urea)', 'bags',       3),
  ('Fertilizer (DAP)',  'bags',       4),
  ('Fertilizer (MOP)',  'bags',       5),
  ('Billets',           null,         6),
  ('Bitumen',           null,         7),
  ('Empty',             null,         8),
  ('N/A',               null,         9)
on conflict do nothing;

insert into public.statuses (name, system_only, is_final, sort_order, step, problem) values
  ('Allocated',       false, false, 1,  'allocated',    false),
  ('Loading',         false, false, 2,  'loading',      false),
  ('On Way',          false, false, 3,  'on_way',       false),
  ('Arrived',         false, false, 4,  'arrived',      false),
  ('Offloaded',       false, false, 5,  'offloaded',    false),
  ('On Way Back',     false, false, 6,  'on_way_back',  false),
  ('Back in Yard',    false, false, 7,  'back_in_yard', false),
  ('Waiting Fuel',    false, false, 8,  null,           true),
  ('In Yard - Repair', false, false, 9, null,           true),
  ('Breakdown',       false, false, 10, null,           true),
  ('Standby',         false, false, 11, null,           true),
  ('Completed',       false, true,  12, null,           false),
  ('Cancelled',       false, true,  13, null,           false),
  ('Replaced',        true,  true,  14, null,           false)
on conflict do nothing;

insert into public.clients (name) values
  ('HANANN INVESTMENT COMPANY LTD'),
  ('MSC'),
  ('NFT'),
  ('JIOGRAFIA KENYA HOLDING COMPANY LTD'),
  ('MAISHA MINERAL FERTILIZER'),
  ('GREEN EYE ENERGY'),
  ('SUNANA BENNY'),
  ('APEX STEEL ROLLING MILL'),
  ('ROOFINGS ROLLING MILLS UG'),
  ('YOUFA')
on conflict do nothing;

insert into public.places (name) values
  ('PORT'), ('BERTH 11'), ('BERTH 13'), ('SHED 6'), ('SHED 7/8'),
  ('TOYO WAGON SIDING'), ('MAKUPA CFS'), ('YARD'), ('NFT YARD (NAIROBI)'),
  ('MAVUNO'), ('EPZA'), ('CABANAS'), ('NAIVASHA ICD'), ('KAMPALA'), ('MALABA')
on conflict do nothing;
