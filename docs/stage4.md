# Stage 4: one line per job (built and released 22/12/2026)

Released to production 22/12: migration `job_lines`, then app b381be9 (no backup, by choice).

## What changed
- **Migration `20261228000100_job_lines.sql`**: read functions only. No new tables, no data written, no triggers, no cron.
  - `job_lines(from, to)`: one line per Job File (amendments together) with truck-days, trips (shift report),
    notes (cancelled / billed / ready / to check / no allocation line), moved-no-note days, invoices, and a state.
  - `job_line_detail(key, from, to)`: the allocation lines, delivery notes, Ethos trips and invoices of one job.
  - `job_control_totals(from, to)`: the counts. **Home and Job control both call it, with the same 14 Nairobi days.**
  - All job control only (`app.require_job_control`); the inner `app.job_line_items` cannot be called by anyone.
- **States**
  - *To match*: a note to check (CHECK, SUGGESTED, or SURE with GPS against it, not yet decided), a note of a known truck
    with no allocation line, or a truck-day that moved with no note (shunting included, as agreed).
  - *Ready to bill*: every unbilled active note is SURE and ready, nothing to match.
  - *Invoiced*: every active note is billed (per_billed 100 or on a submitted invoice).
  - *Open*: anything else (notes may still come, no GPS and no note, ...).
  - Billed notes never count as to match. Cancelled notes are shown but never block.
- **Grouping**: a truck-day with no Job File joins the job of the note linked to it; others are grouped per client as
  "No Job File yet". Notes with no Job File and no allocation are "No Job File in Ethos".
- **Screens**: new `/jobs/lines` (To match / Ready to bill / Open / Invoiced / All, find, dates up to 62 days, tap a line
  for its details, link to Match Ethos). A "Jobs" totals card on Home and on Job control. Existing flag sections and the
  existing "to check" badge are unchanged.

## Tests
- DB 329 pass (10 new in `tests/db/job-lines.test.ts`): ready, invoiced (per_billed and invoice line), billed CHECK not
  counted, moved-no-note shunting, multi-day trip (later days covered), 00:10 Ethos trip on the next Nairobi day,
  no GPS / recent day open, fileless day joins its note's job, cancelled and standby jobs left out, note with no line,
  totals = lines counted, dispatcher / Finance-type / anon refused, 62-day limit.
- Unit 240 pass, tsc and lint clean.
- 320 px (local demo data, removed): no sideways scroll on any tab; Home, Job control and Jobs show the same numbers
  (5 to match, 2 ready). Dispatcher: `/jobs/lines` redirects with "no access", no card on Home. No console errors.
- Rollback test PASSED (functions, triggers, columns identical; no data touched).

## Production numbers (read-only dry run, 22/12)
| | Before | After |
|---|---|---|
| Jobs card (last 14 days) | — | 31 jobs: 24 to match, 0 ready, 2 invoiced, 5 open |
| Notes ready to bill (14 days) | — | 34 |
| Notes to check / no line (14 days) | — | 115 / 30 |
| Moved, no note, 8–17 Dec | 133 (Stage 3) | 133 (same) |
| Lines with a Job File | 261 | 261 |
- `truck_day_match_list` 14 days: 89 ms on production.

## Release order
1. Apply migration `job_lines` (functions only).
2. Push the app to `claude/new-session-jwbjkc`.
No Edge Functions or cron change.

## Rollback
`supabase/rollback/stage4-job-lines/rollback.sql` (drops the 4 functions). App: revert the Stage 4 commit.
The app shows "Job totals could not be loaded" instead of breaking if the functions are missing.

## Live check (22/12, view only, 320 px)
- Home, Job control and Jobs agree: 31 jobs, 24 to match, 0 ready, 5 open, 2 invoiced. Pages load in 2–3 s.
- All tabs: no sideways scroll, no console errors; an opened job lists its items.
- Not logged in: the totals function is refused (401). Allocation lines with a Job File: 261 (unchanged).
- Live screenshots were kept out of Git (they show client names and invoice numbers).

## Open question
"Ready to bill" counts a job only when the whole job is clean (0 today). Whether ready notes of a partly matched job
should be billable earlier is still to be decided.
