# Stage 3: matching Ethos to truck-days, in the database

Built 21/12/2026. **Released 22/12/2026** (migration `ethos_matching`, first full run, app 16e45f5; no backup, as decided).

## What it does
Every Ethos delivery note gets one **link** to a truck-day-job (one truck, one date, one allocation job), with a level,
the method, the reason, GPS support and job control's decision. Each trip follows its note.

| Level | When |
|---|---|
| **SURE** | picked by the dispatcher at allocation; or same truck + slip on the shift report within 3 days; or same truck + same Job File (amendments count) on the note's date, else the latest earlier day within 2 |
| **SUGGESTED** | the line has no Job File yet, same truck and date (or the latest earlier day within 2), **and** the cargo owner, route or Ethos description agrees with exactly one line |
| **CHECK** | the line has another Job File; no Job File in Ethos; nothing agrees; several lines; the same file on two clients' jobs that day; cancelled in Ethos but linked; a trip cancelled while its note is active |
| no allocation | no line for the truck in 0–2 days |
| cancelled | cancelled in Ethos and not linked |

- Shunting is matched like any job. Standby and Yard / Workshop are left out. Cancelled allocation jobs are left out.
- **GPS supports, never makes, a match.** `agrees` / `disagrees` / `job has no site` / `no GPS on this truck`.
  A SURE note with **GPS disagrees** is not **Ready to bill** until job control confirms it.
- **Ready to bill** = SURE, not cancelled, not rejected, and GPS does not disagree (or job control confirmed).

### Truck-days with no note
Each allocated truck-day-job without a note gets one reason, and only the last one needs action:
covered by an earlier note (later days of the same trip: same truck, client and To place, every day allocated),
Standby / Yard (left out), didn't move (under 5 km on GPS), note may still come (last 7 days), no GPS, **moved with no note**.

### Job control decides
- **Confirm**: the note's Job File is written to the allocation **only where the line has none**. A Job File chosen by staff
  is kept and shown. The cargo-owner rule still applies: a file of another client is refused and nothing is written.
- **Choose line…**: another line of the same truck, from the week before the note to the day after.
- **Not this truck**: the note stays unlinked.
- **Back to automatic**: the matcher decides again (a Job File written earlier stays on the allocation).
- Confirmed and rejected links are never changed by the matcher. A confirmed note cancelled in Ethos goes to CHECK and keeps
  its confirmation.

### When it runs (pg_cron)
- `ethos-match` at :15 and :45, five minutes after each Ethos copy: only the dates of notes, trips, allocation lines and
  shift-report lines changed since the last run (±3 days, within 60 days).
- `ethos-match-night` 00:50 Nairobi: the full last 60 days.
- Job control can check a range now (up to 62 days) from the page.

## Who sees what (in the database)
- `ethos_links`, `ethos_link_history`, the list and decision functions: **job control only** (RLS and a permission check
  in every function). Dispatchers, Finance-type users and the public get nothing.
- Not in the audit log (the audit log is readable outside job control). Every change, the matcher's and people's, is kept
  with who and when in `ethos_link_history`, which only job control can read.
- Job Files written on confirm are allocation changes and go to the audit log as before.
- Ethos is only read. Nothing is written to Ethos.

## What changed
- Migration `20261227000100_ethos_matching.sql`: helpers, `ethos_links`, `ethos_link_history`, `app.match_runs`,
  the matcher (`app.ethos_match_compute` / `_apply` / `_run`), decisions (`ethos_link_confirm`, `_reject`, `_reset`,
  `ethos_match_now`), reading (`ethos_link_list`, `truck_day_match_list`, `ethos_link_line_options`), two cron jobs.
  No existing table, function or data is changed.
- App: new page **/jobs/match** (job control): To check / Suggested / Moved, no note / Ready to bill / Sure /
  Trips to check / Not this truck / All truck-days, with totals at the top. Link "Match Ethos" on Job control.
  The old preview (/jobs/matching) stays until you are happy with this page.

## Tests
- DB 319/319 (19 new in `tests/db/ethos-matching.test.ts`): each level, slip within 3 days, latest earlier day, amendments,
  midnight (23:30 stays that day, 00:10 is the next), multi-day trips (covered), cancelled jobs / notes / trips, trucks with no
  GPS, GPS disagrees blocks Ready to bill until confirmed, never replacing a confirmed link or a staff Job File, the
  cargo-owner refusal, choose line (other truck refused), reject / reset, changed and nightly runs, wrong permissions
  (dispatcher, Finance-type, anon).
- One old test (`cargo-owner`) counted every audit row of `job_file_owners`; it now counts only its own files (test order).
- unit 240/240, type check and lint clean.
- Rollback test PASSED: functions, triggers and columns identical to before; links, history and runs kept.
- Local 320 px with demo data (local only, removed after): screenshots in `docs/screens/stage3`; no page errors, no sideways
  scrolling; a dispatcher is refused /jobs/match.

## Before / after (production, read-only dry run, 21/12/2026)
Delivery notes 08/12–17/12 (198 notes):

| | Preview today | Database |
|---|---|---|
| SURE | 74 | **74 (the same 74 notes)** |
| SUGGESTED | 76 | 44 |
| CHECK | 17 | 49 |
| no allocation / cancelled | 31 | 30 / 1 |

The 32 notes that move from SUGGESTED to CHECK are the ones where the owner, route and description **don't** agree with the
line (the spec's rule 3). They are real conflicts:
- 20 notes of SAL-ORD-2026-00258 (MULJIBHAI MADHVANI), 11–13/12, on trucks allocated to MSC / NFT;
- 3 of SAL-ORD-2026-00259 (ABDI) on HANANN / SUMCOR lines; 2 of 00162 (SPEARS) on APEX / MSC; 2 of 00257 (SONGHONG) on GREEN EYE;
- 1 each: 00263 and 00254 (RVP) on MAISHA / AUTOPORTS; 00240 and 00194 (MAISHA) on GREEN EYE; 00262 (FULLZE).

Trips 08/12–17/12: SURE 64, SUGGESTED 42, CHECK 46, no allocation 13, cancelled 1.
Last 60 days: 1,906 notes (76 SURE, 52 SUGGESTED, 58 CHECK, 1,639 with no allocation line because allocations started
recently, 81 cancelled). The 60-day check took 9.3 s on production (without GPS and writes).

## Release order (when approved)
1. Migration `20261227000100_ethos_matching.sql` (new tables and functions only; schedules the two cron jobs).
2. First full run: `select app.ethos_match_run('full');` (fills the links; nothing else changes).
3. App: push to `claude/new-session-jwbjkc` (adds /jobs/match and the link).
No Edge Function changes.

## Rollback
`supabase/rollback/stage3-matching/rollback.sql`: removes the cron jobs and functions; links, history and runs move to the
schema `rollback_stage3`. Job Files confirmed onto allocations stay (people's decisions, each in the audit log).
Then redeploy the previous app commit.

## Could not check
- The page on production data (local has almost no allocations; used demo data).
- The time of the full run including GPS and writes on production (compute alone: 9.3 s).
- Notes with several possible lines where exactly one agrees: none in 08–17/12 to look at.

## Live check (22/12/2026, view only, as Issa, 320 px)
- First full run: 3,341 records (1,906 notes, 1,435 trips) in the last 60 days; 0 Job Files changed on allocations (261 before and after);
  0 audit-log rows added; cron jobs `ethos-match` and `ethos-match-night` scheduled.
- 08/12–17/12 notes: SURE 74 (the same 74), SUGGESTED 52 (the 44 of the dry run + 8 notes copied from Ethos after it,
  MAT-DN-2026-08677…08685), CHECK 50, no allocation 30, cancelled 1.
- Page totals 08/12–17/12: To check 55 (50 CHECK + 5 SURE with GPS disagrees), Suggested 52, Moved with no note 133,
  Ready to bill 69. Every tab loads in about 2 s, no sideways scrolling, no page errors. Screenshots in `docs/screens/stage3-live`.
- Not signed in: the list function answers 401 and the table "permission denied".
- Nothing was confirmed or rejected on production.
