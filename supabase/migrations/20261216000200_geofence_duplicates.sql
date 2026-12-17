-- Duplicate geofences (approved 16/12/2026), checked against their shapes in Wialon:
--  * "Cyst EPZA" is the same 400 m circle as "Cust EPZA", so every EPZA visit was counted twice.
--    It becomes "other" (locked); its visits are saved whole in app.site_type_undo, then removed.
--  * "malaba border" lies inside "BORDER - Malaba Kenya Customs Entrance": stays "other", locked.
--  * "NICD" (20 km²) contains "INLAND DRY PORT - Naivasha": stays "other", locked.

alter table app.site_type_undo add column old_row jsonb;
alter table app.site_type_undo drop constraint site_type_undo_kind_check;
alter table app.site_type_undo add constraint site_type_undo_kind_check
  check (kind in ('geofence', 'visit', 'removed_visit'));

create temporary table dup_change (wialon_id bigint primary key, name text not null) on commit drop;
insert into dup_change values (36, 'Cyst EPZA'), (44, 'malaba border'), (45, 'NICD');

insert into app.site_type_undo (batch, kind, row_id, wialon_id, old_type, old_locked, new_type)
select '2026-12-16 duplicates', 'geofence', g.id, g.wialon_id, g.site_type, g.type_locked, 'other'
  from public.gps_geofences g join dup_change c on c.wialon_id = g.wialon_id and g.name = c.name;

insert into app.site_type_undo (batch, kind, row_id, wialon_id, old_type, new_type, old_row)
select '2026-12-16 duplicates', 'removed_visit', v.id, v.geofence_id, v.site_type, 'other', to_jsonb(v)
  from public.site_visits v
  join public.gps_geofences g on g.wialon_id = v.geofence_id
  join dup_change c on c.wialon_id = g.wialon_id and g.name = c.name;

delete from public.site_visits v
 using public.gps_geofences g, dup_change c
 where g.wialon_id = v.geofence_id and c.wialon_id = g.wialon_id and g.name = c.name;

update public.gps_geofences g
   set site_type = 'other', type_locked = true, updated_at = now()
  from dup_change c
 where c.wialon_id = g.wialon_id and g.name = c.name;
