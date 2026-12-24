# Auto Trucks Control Tower
Independent production release for the Auto Trucks operational workflow. It does not deploy or modify the existing OPS worker or database.

- Worker: `autotrucks-control-tower`, custom host `control.autotrucks.co.ke`.
- Supabase: independent Control Tower project. Browser configuration contains a publishable key only.
- Operator authentication is scoped to this database. Dashboard permission permits read-only access to evidence; allocation and shift mutations use validated RPCs and date/base authorization. The provider integrations are server-side read-only.
- Allocation pulls the full active Ethos customer master and consignee catalogue. Job files filter by exact ERP customer ID or normalized consignee, or both when both are selected. Saves validate the selected parties and an eligible job file or the explicit "No job file created" or "Pending confirmation" state. Billing client and consignee are retained separately; the consignee is preferred for operational reporting when selected. Customer catalogue refreshes hourly.
- Do not copy provider credentials, service-role keys, driver personal data or database exports into this repository. Do not point this release at the existing OPS database.
- Tests: `node tests/dispatch-model.mjs`, `node tests/snapshot-api.mjs`, `node tests/live-normalize.cjs`, `node tests/tracking.mjs`, `node tests/whatsapp-report.mjs`, `node tests/staff-accounts.mjs`.
- Deployment configuration is in `wrangler.jsonc`. The frontend must be deployed separately; existing OPS CI/CD remains unchanged.

## Dispatch and local checks

The dispatch UI and model include the features recovered from the live
`dispatch-draft-protection-1` release. The Worker serves `public/dispatch-ui.mjs`
through its assets binding so there is only one copy of the UI to maintain.
The release depends on the Control Tower functions `ct_handover_context`,
`ct_work_summary`, `ct_shift_activity_choices`, `ct_save_trip_lines_v3`,
`ct_mark_trip_arrived_v3` and `ct_close_shift_v3`.

`migrations/` holds the 17 migrations recorded on the hosted project, named by their hosted
version. The text is as deployed, except one personal email replaced by a placeholder in
ct_03. They are a record of what is already live: do not apply them to that project again.
The hosted data is not included. `functions/` holds the GPS sync, Ethos sync and
`staff-accounts` source as deployed.

`node tests/database.mjs` builds a throwaway database from those migrations and exercises
the real save, handover and close functions. It needs a local Postgres in
`TEST_DATABASE_URL` and refuses any other host. `tests/db/shim.sql` replaces pg_net, pg_cron
and Vault, so nothing is sent or scheduled.

`.github/workflows/control-tower.yml` runs every check here. It does not deploy.

Run `node tests/dispatch-browser.cjs` with Playwright and Chromium installed.
For system Chromium set `CHROMIUM_PATH=/usr/bin/chromium`. The test intercepts
all page requests and simulates sign-in and saves without touching a live account.
Saving one truck leaves other edits open. Unsaved work is kept on the device per user for 24
hours and offered again after a reload or a new sign-in. The sign-in itself lives only in the
browser tab, for at most 10 hours.

`node tests/screens-browser.cjs` clicks through every screen, with every role and on a phone, with sample
records (set `SHOTS=<folder>` for pictures). `node preview/build.mjs <folder>` builds that same
clickable preview. It holds invented records only and no live address.

## One system (one-system-1, released 24 December 2026)

Dispatch and tracking are one site at `/`. `/dispatch` redirects there and the old `#page` links still open the right page.
- `public/access.mjs` lists the pages, the roles and the Hidden / Can see / Can work choices. `ct_17_page_access` applies the same rules in the database (`profiles.pages`, `app.ct_sees`): truck positions, movements and site visits need a tracking page; allocations and shift records need the base. `tests/database.mjs` compares the two for every role.
- `pages` is null for accounts saved before this release: they get the pages that belong to their permissions.
- `public/tracking.mjs` draws the live map list, delays, jobs, alerts and the truck panel from `/api/snapshot`. `public/map.mjs` draws the map.
- Map pictures come from OpenStreetMap (address in `live-config.js`; empty means no roads, only towns). Their rules: keep the credit visible, keep the site address in the request, no automated test may load them. Only a person looking at the page may. The service has no guarantee; another provider needs a new address there and in the policy in `worker.mjs`.
- Release order: `ct_16`, `ct_17`, then the Worker. The Worker reads `profiles.pages`.

## Daily management report (released with the one system)

`ct_16_daily_report` adds `ct_daily_report(base,date)`, `ct_daily_overview(date)`, `ct_sign_daily_report(jsonb)` and the table `ct_daily_report_version`.

- Every figure on the page, in the PDF, the CSV and the WhatsApp text comes from `app.ct_daily_build`. No screen counts for itself.
- A truck is missing when it owed an answer in an ended shift and has no trip, NIL reason, on-road record or handover status. GPS kilometres are shown beside it as evidence only.
- Provisional from 07:00 the next morning, due by 09:00. Signing needs `shift.reopen` (Supervisor, Administrator), an ended day and closed shifts.
- A signed version cannot be edited or deleted. A later change shows on the report and needs a new version with a reason; the old figures stay.
- A delivery note matches a trip only on slip digits, the same truck, a submitted note and a posting date from one day before to seven days after.
- Undo: put the previous Worker version back. The table and functions may stay; nothing else reads them.

## Release record: one-system-1 (24 December 2026)

- Database: `ct_16_daily_report`, `ct_17_page_access`, `ct_18_no_lost_reports`, `ct_19_no_lost_allocations`.
- Worker versions: `71d8935b` (first), `94c67c3c`, `ffafba23`, current `3fb96599-6af7-4132-92c5-da512701eee4`. To go back to continuity-1: `289509bd-224a-4f20-9b5a-cc01a714737b`; the four migrations can stay, the older page works with them.
- `ct_18` and `ct_19`: a save sends what the page knew (`seen`). If someone else saved the truck or the allocation since, nothing is written and the person chooses which version to keep. `ct_save_trip_lines_v3` and `ct_save_allocation_plan_v2` stay for pages opened before this release.
- A truck last seen standing with a quiet tracker is shown as parked, not as "No signal".
- The operational records of 22-23 December were deleted with the owner's approval. They are in the schema `backup_20261224_evening`; restoring them was tried in a transaction that was rolled back, and every row matched. Keep both backup schemas until the owner approves their removal.
- The live A to Z test used temporary TEST accounts, trucks, drivers and trailers, all removed afterwards. The TEST signed reports were removed with `ct_signed_report_is_final` switched off for that one transaction and on again. The audit history keeps the trace.

## Release record: continuity-1 (24 December 2026)

Live, approved by the owner. Order used: backup, `ct_15_continuity`, `staff-accounts`, Worker.
- Backup: schema `backup_20261224` in the same database, closed to all app roles. Remove it only
  with the owner's approval.
- `staff-accounts` runs with the gateway JWT check off because this project signs ES256 tokens.
  The function verifies the caller with Supabase Auth and requires an active administrator.
- The Worker was sent with `release/pack.mjs`, which puts the public files inside the Worker for
  networks where the separate asset upload fails. A normal `wrangler deploy` also works elsewhere.
- To go back, redeploy Worker version `1b412525-9c80-49da-b62f-88582bba2d90`. The database rules
  stay: handovers carry without the earlier shift being closed, and trips are no longer set equal
  to containers when both are given.

## Tracking and handover

Run `node tests/isolation.mjs` alongside the four tests above from this directory.
It checks the Worker route, browser connection policy and configured Supabase hosts offline.

Dispatch and tracking use the same shift boundaries. Before 06:00 EAT the third
shift belongs to the previous operational date. The snapshot uses the authorized
incoming handover for the selected shift and matches by base, truck and allocation
line. Handover notes stay in dispatch. A breakdown alone is not journey evidence.
Secondary work is included in dispatch reports and excluded from primary trip counts.

In Data integrity & mapping, filter by **Last seen moving · overdue** to review
linked trucks whose last fix is over 15 minutes old and whose recorded speed
exceeded 2 km/h. The Wialon sync indicator tracks position pulls. A successful
pull does not guarantee a recent fix for each truck. Overlap warnings list the
competing dispatch references, dates, slots and bases for manual review.

The fleet, GPS movements and site events share an assignment lookup. Dates use East Africa time.
An unfinished active line with on-road shift evidence or recorded operational progress can carry
forward. A plan alone stays on its allocation date. The lookup uses the recorded on-way time
when available, otherwise midnight on the allocation date. A recorded finish ends the window.
Overlapping windows stay unmatched for review. A GPS match never proves delivery.
The snapshot includes seven calendar days, plus unfinished allocations of any age from
`ct_continuity_context`.

## Production verification before release

1. Confirm the deployed Worker and route match wrangler.jsonc. Verify the Cloudflare version
   against the approved build. A health response alone cannot verify the data feeds.
2. In Control Tower project fsdecqszibvqgmkvwgai, inspect the deployed GPS and Ethos sync
   functions, their outbound provider hosts and their database destination. Verify separate
   provider credentials by account or token identifiers without recording secret values.
   The repository-level supabase/functions directory belongs to OPS and does not establish
   which functions run in Control Tower. Do not deploy it as a shortcut.
3. Inspect scheduled jobs and the definition of app.ct_request_sync. Verify destinations
   for GPS, geofences, customers, orders, delivery trips and notes. Migration ct_12 schedules
   customer refresh at minute 11 each hour. Check actual run history for each feed.
4. Compare source timestamps and counts with Control Tower records by feed. The dashboard
   shows only the latest sync attempt per provider. Verify an overnight assignment across
   dispatch, fleet, visits and reporting with isolated test records before promotion.
5. Verify OPS independence in a test environment by denying access to OPS destinations
   there and checking that both provider feeds still advance. Leave production OPS running.
