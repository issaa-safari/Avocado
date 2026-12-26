-- ct_30b: first place / site / customer links for shared-site delay tracking. Data only.
-- Apply after ct_30, once, in one transaction, after the owner has reviewed every line.
-- Wialon ids are the geofence ids in Control Tower GPS sites (gps_geofences.wialon_id).
-- Free hours left empty use the customer's default (clients.free_hours). Set each customer's
-- hours per site afterwards in Customer time > Set customer hours.
-- New Wialon geofences (CRSG Kampala, KTDA Kapsuser, a tighter RVP Nakuru) are not here yet:
-- add them once drawn in Wialon and synced.

-- Customer sites that were typed "loading", so their waits were never measured.
update public.gps_geofences set site_type='customer',type_locked=true,updated_at=now()
 where wialon_id in (10,2) and site_type<>'customer';   -- 10 Cust Wu Yi (Youfa yard), 2 Cust Apex Piping Systems

-- Places used on allocations -> the delivery sites they cover. A general place (ATHI-RIVER,
-- NAIROBI) lists every site there; the job's customer then picks the right one.
insert into public.place_geofences(place_id,wialon_geofence_id)
select p.id,x.site from (values
 ('ATHI-RIVER',25),('ATHI-RIVER',10),('ATHI-RIVER',35),('ATHI-RIVER',27),('ATHI-RIVER',2),('ATHI-RIVER',7),
 ('NAIROBI',25),('NAIROBI',10),('NAIROBI',35),('NAIROBI',27),('NAIROBI',2),('NAIROBI',42),
 ('EPZA',42),('MAVUNO',7),('NAKURU',41),('BONJE (KYOGA)',40),('TIMAU',37),('BARINGO',38),('KAMPALA',26)
) x(place,site) join public.places p on p.name=x.place and p.merged_into_id is null
join public.gps_geofences g on g.wialon_id=x.site
on conflict (place_id,wialon_geofence_id) do nothing;

-- Customer -> its own sites. RVP already holds 25 (Mombasa Rd drop, used for De Hues) and 41 (Nakuru).
insert into public.client_geofences(client_id,wialon_geofence_id,role,free_hours)
select c.id,x.site,'site',null from (values
 ('YOUFA',10),                 -- Ethos SAL-ORD-2026-00241 Cargo King / youfa; 29 stays Nov–Dec
 ('SUMCOR INDUSTRIES LTD',37), -- CUST - Timau (Sumcor)
 ('HANANN INVESTMENT COMPANY LTD',39), -- CUST - Olkaria (Hanann)
 ('ROOFINGS ROLLING MILLS UG',26),
 ('SONGHONG',38)               -- Ethos trip stops: SONGHONG FREIGHT, BARINGO
) x(client,site) join public.clients c on c.name=x.client and c.active
join public.gps_geofences g on g.wialon_id=x.site
on conflict (client_id,wialon_geofence_id) do nothing;

-- To confirm with operations before enabling (uncomment the lines that are right):
-- insert into public.client_geofences(client_id,wialon_geofence_id,role) select c.id,x.site,'site' from (values
--  ('APEX STEEL ROLLING MILL',35),('APEX STEEL ROLLING MILL',27),   -- CUST - Apex Steel / APEX Coil
--  ('MAISHA MINERAL FERTILIZER',7),                                  -- CUST - Mavuno
--  ('NATIONAL CEMENT',40)                                            -- CUST - Bonje / Kyoga (cement)
-- ) x(client,site) join public.clients c on c.name=x.client and c.active
-- on conflict (client_id,wialon_geofence_id) do nothing;
