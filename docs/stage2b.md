# Stage 2B: truck progress (built 21/12/2026, local only)

Steps: Allocated → Loading → On Way → Arrived → Offloaded → On Way Back → Back in Yard (new, finishes the truck).
Waiting Fuel, In Yard - Repair, Breakdown, Standby are a problem flag that keeps the step.

GPS (end of each gps-sync run, `apply_gps_steps`): forward only, never before a person's last step, 10 minutes inside.
- From place's sites (else any loading site): Loading, then On Way when it leaves
- Job's exact sites (else To place's sites, else the client's only visited site): Arrived; leaving = Offloaded ("GPS: left the client") + On Way Back
- A yard after Offloaded / On Way Back: Back in Yard
- Not for shunting or cancelled jobs. Queue sites: time shown apart, never Arrived.

## Release order (after a checked backup and your OK)
1. Migration `20261224000100_truck_progress.sql`
2. Edge Function `gps-sync` (repo version; the live one is v6 = `supabase/rollback/stage2b-progress/gps-sync-index.before.ts`)
3. App: push to the live branch

## Rollback (reverse order)
1. App: push commit 0784c72 (Stage 2) to the live branch
2. Deploy `gps-sync-index.before.ts` as gps-sync
3. `psql "$DB" -v ON_ERROR_STOP=1 --single-transaction -f supabase/rollback/stage2b-progress/rollback.sql`
   (tested: `node supabase/rollback/stage2b-progress/test-rollback.mjs` → PASSED). Step history is moved to
   schema rollback_stage2b, never deleted. Roll back 2B before ever rolling back Stage 2.
