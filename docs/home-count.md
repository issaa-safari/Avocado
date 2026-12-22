# Faster Home: saved Job control count (built 22/12/2026, NOT released)

Why: Cloudflare error 1102 ("Worker exceeded resource limits") at 16:50 on 22/12. Home worked out all of Job control
on every visit by a job_control user, just for the "N to check" badge: 120-260 ms of CPU per Home load on real data.

## What changed
- Migration `20261229000100_job_control_snapshot.sql`: one-row table `job_control_snapshot` (count, per-section counts,
  when, by whom) and `job_control_snapshot_save()`. Job control only (RLS and the function). No audit trigger (worked-out
  numbers, not people's changes). An older calculation never replaces a newer one. No existing data touched.
- Home reads the saved count (one small query). If it is older than 15 minutes, Home works it out again *after* the
  page has been sent (`after()`), so the page itself never waits for it or fails because of it.
- Job control saves its own count after its page is sent, so Home shows the same number as the Job control page.
- Same number as before (same function). The badge can be up to 15 minutes old.

## Tests
- DB 332 pass (3 new: save/read and newest wins; dispatcher, Finance-type and public cannot read or save; bad count,
  future time, no audit trigger). Unit 240 pass, typecheck and lint clean.
- Local app: Home 26 to check = Job control 26 to check = saved 26; no errors.
- Rollback test PASSED (functions, triggers, columns identical; the count table is kept aside, not dropped).

## Release order
1. Apply migration `job_control_snapshot`. 2. Push the app. (If the app goes first, Home shows no badge until the
migration is applied; nothing breaks.)

## Rollback
App first (revert the commit), then `supabase/rollback/home-count/rollback.sql`.
