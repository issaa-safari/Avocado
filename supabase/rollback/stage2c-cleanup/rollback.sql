-- Rollback of Stage 2C (20261225000100_cleanup.sql). Run once, as the database owner, before (or without) Stage 3.
-- Puts back the grants and comments exactly as they were. The place_geofences rows the migration may have copied
-- are kept: they repeat a place's own site, which is what the app uses since Stage 1B (production had 0 to copy).
-- The app must go back with it (commit before Stage 2C), because the old truck status dropdown used set_truck_status.
begin;
grant execute on function public.save_allocations(jsonb) to authenticated;
grant execute on function public.set_truck_status(uuid, uuid) to authenticated;
grant execute on function public.job_file_search(text) to authenticated;
comment on function public.save_allocations(jsonb) is null;
comment on function public.set_truck_status(uuid, uuid) is null;
comment on function public.job_file_search(text) is null;
comment on column public.places.wialon_geofence_id is
  'GPS site of this place. For a job starting here, this site counts as the loading site, even if it is a yard.';
commit;
