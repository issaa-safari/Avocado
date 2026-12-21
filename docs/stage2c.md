# Stage 2C: cleanup (built 21/12/2026, not released)

## What changes
- `save_allocations`, `set_truck_status`, `job_file_search`: signed-in users can no longer call them (kept for the rollback).
  - `save_allocations` was an open side door: it skipped the Stage 2 owner rules and the 2B still-out question. The app
    only uses `save_allocation_plan`, which still calls it inside the database.
  - `set_truck_status` changed a truck with no step history. The old dropdown on the allocation screen is removed; trucks
    move with the step card (`set_truck_step` / `set_truck_problem`).
  - `job_file_search` and the unused `searchJobFiles` action are replaced by `job_file_find`.
- A place's sites: job control and the matching preview read `place_geofences` (Stage 1B) instead of the old single
  column `places.wialon_geofence_id` (kept, marked "no longer used"). Production has 0 places to copy.
- No data is changed or dropped.

## Release order
1. Migration `20261225000100_cleanup.sql`.
2. App (this branch) to the live branch.

No Edge Function changes.

## Rollback (2C first, then 2B if needed)
1. App: push the commit before Stage 2C.
2. `supabase/rollback/stage2c-cleanup/rollback.sql` (tested: `node supabase/rollback/stage2c-cleanup/test-rollback.mjs`).
