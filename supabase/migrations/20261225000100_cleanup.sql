-- Stage 2C: cleanup (built 21/12/2026). Nothing is dropped and no data changes; old functions are kept
-- (for the rollback) but signed-in users can no longer call them.
--
--  1. public.save_allocations: the old save. The app saves through public.save_allocation_plan, which
--     adds the Stage 2 owner rules and the Stage 2B still-out question and then calls this one. Calling it
--     directly skipped both. Now only the database itself (security definer functions) can call it.
--  2. public.set_truck_status: changed a truck's status with no step history, time or reason. Trucks now
--     move with set_truck_step / set_truck_problem (Stage 2B).
--  3. public.job_file_search: the first Job File search; the app uses job_file_find (Stage 2).
--  4. places.wialon_geofence_id: the single site of a place, replaced by place_geofences (Stage 1B, which
--     copied it). Any value set since is copied again; the column is kept, marked as no longer used.

-- 1-3
revoke execute on function public.save_allocations(jsonb) from public, anon, authenticated;
revoke execute on function public.set_truck_status(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.job_file_search(text) from public, anon, authenticated;
comment on function public.save_allocations(jsonb) is
  'Internal since Stage 2C: called by app.allocation_plan_stage2 through public.save_allocation_plan. Not callable by users.';
comment on function public.set_truck_status(uuid, uuid) is
  'Retired in Stage 2C: use set_truck_step / set_truck_problem (they keep the step history). Not callable by users.';
comment on function public.job_file_search(text) is 'Retired in Stage 2C: use job_file_find. Not callable by users.';

-- 4
insert into public.place_geofences (place_id, wialon_geofence_id)
select p.id, p.wialon_geofence_id from public.places p
 where p.wialon_geofence_id is not null
   and not exists (select 1 from public.place_geofences g where g.place_id = p.id and g.wialon_geofence_id = p.wialon_geofence_id);
comment on column public.places.wialon_geofence_id is
  'No longer used (Stage 2C): a place''s sites are in place_geofences. Kept so no data is lost.';
