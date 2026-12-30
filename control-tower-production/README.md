# Auto Trucks Control Tower
Independent production release for the Auto Trucks operational workflow. It does not deploy or modify the existing OPS worker or database.

- Worker: `autotrucks-control-tower`, custom host `control.autotrucks.co.ke`.
- Supabase: independent Control Tower project. Browser configuration contains a publishable key only.
- Operator authentication is scoped to this database. Dashboard permission permits read-only access to evidence; allocation and shift mutations use validated RPCs and date/base authorization. The provider integrations are server-side read-only.
- Allocation pulls the full active Ethos customer master and consignee catalogue. Job files filter by exact ERP customer ID or normalized consignee, or both when both are selected. Saves validate the selected parties and an eligible job file or the explicit "No job file created" or "Pending confirmation" state. Billing client and consignee are retained separately; the consignee is preferred for operational reporting when selected. Customer catalogue refreshes hourly.
- Do not copy provider credentials, service-role keys, driver personal data or database exports into this repository. Do not point this release at the existing OPS database.

## December tracking desk

The 24 December live Worker and its twelve assets were recovered in f953b5d.
The operational function reference under baseline is for comparison only.
This repository does not bootstrap an empty Supabase project.

Use the Control Tower directory as the working directory. Run the suites in tests
with Node and set CHROMIUM_PATH for both browser suites. The browser fixtures intercept
all requests. The historical live-ui test also exercises the legacy rendering code.

For a project already on the 24 December schema, apply ct_25_tracking.sql and
ct_26_reports.sql together, once, in one transaction. Test the transaction with
a rollback first. Check both cron jobs, run history, page and base permissions.
The database rejects the old arrival-only RPC. Existing staff tabs should reload.
A prior Worker by itself cannot roll back the database changes.

Run `node bundle.mjs` then bundle entry.mjs in ESM format with esbuild for the
single Worker deployment. Use a versions upload, check the previously active version,
then activate only the approved build of autotrucks-control-tower. The served static
files are explicitly listed in bundle.mjs. The root OPS deployment workflows do not
apply. Do not publish public/ as a separate website.

### Operating the desk

- Alerts shows active cases, the seven-day movement register and case history.
  The tracking preset grants case work via job_control. Administrators should review
  existing profiles. Management remains read-only. Supervisors or administrators
  can grant temporary file approvals for a specific active assignment. The owner,
  evidence and file deadline are required. Verify the Ethos file before resolution.
- Monitor runs every minute against the latest available Wialon data. Positions
  normally sync every five minutes. A moving fix is a review signal. GPS history
  reconciles completed segments of at least 2 km from the last 24 hours. The first
  run includes recent movements predating the desk. Reconcile those with dispatch.
  A route watch needs a destination and ETA. Enter two or more latitude,longitude
  points for a corridor alert. A missed ETA remains visible until case resolution.
- Customer delays supports manual verified gates and queues, evidence, timestamps
  and 90 days of visit statements. Admins can set hours per site and the stop event
  per client. Exit is the default. An estimated arrival, missing fix or excess hours
  alone is insufficient to charge a customer. Check with the driver and review evidence.
  Provider exits, two distinct outside fixes after a visit, or staff evidence close a stay.
- Use EAT. Mombasa shifts start at 06:00, 15:30 and 23:00. The night closes at 06:00.
  Confirm delivery in the offload shift. An overnight carried trip requires the actual
  offload timestamp. Manually entered batches are confirmed by shift. Enter journeys
  separately from multi-container quantities. Copy the preliminary report at 07:00
  and sign by 09:00. The scheduled snapshot is in-app. External sharing remains manual.
- Pilot with the manual record for seven days. Compare all departures, including
  unassigned movements, and job files. Reconcile signed trips with evidence. Track
  response times, GPS gaps, customer hours and outstanding cases at every handover.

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

## Tracking control centre

Release the isolated Worker from this directory. Apply ct_27_control and ct_28_desk together in a transaction on the Control Tower project, then refresh the Worker. The optional ct_29_polling migration switches the existing Wialon position schedule to two minutes. It checks the last hour before switching. A watchdog returns to five minutes after rate limiting, two failed position syncs in eight minutes or eight minutes without a successful position sync. Check the actual position sync log as well as cron history. The Ethos and trip history schedules stay unchanged.

- Today covers every permitted base. Use a count to see trucks and Investigate to open a case. Acknowledge or accept each handed-over case. Alerts contains settings, supervisor approvals, route watches and pending allocation reviews for the selected workspace base. Management escalations appear inside Control Tower.
- Truck allocation suggests eligible files when cargo matches order or invoice text or prior cargo assignments. Truck history, invoice links and route matches affect ranking. The invoice sync currently supplies references and links without line descriptions. Review the parties before using a suggestion. Only a verified match can be attached to an open, saved allocation by a tracking officer.
- A speed fix starts the check. Distance is a lower-bound estimate from fresh consecutive positions, reconciled against completed Wialon segments. A single submitted truck-specific Ethos trip in the prior two hours can establish file evidence without a Control allocation. A missing sync or conflicting assignment needs review. The default distance steps in kilometres are 0.5, 2, 5 and 10. Speeding starts above 80 km/h. There is no night restriction.
- Review the initial time thresholds in Alerts before using them as company policy. Road stops default to 30 minutes, delayed dispatch to two hours, border delays to 12 hours and ports to six hours. Empty travel needs explicit empty cargo evidence. Route and ETA risk checks require planned coordinates. Destination checks require a mapped job or destination. Fuel checks require sensor readings, currently unavailable.
- Under Customer delays, map sites to real customers and set free hours, warning and clock stop. Confirm outside queues and loading or offloading with evidence. Only review excess hours for charging after checking contractual terms. Other reports splits waiting and journey signal gaps by EAT calendar day. An unknown release time requires review. Case durations are measured from opening. Historical departure findings remain as originally recorded.
- Run `node tests/control.mjs` and the existing offline browser and model suites. The SQL assertions in `tests/control.sql` use an isolated schema fixture with a simulated signed-in test officer, one moving test truck, one 26-hour visit, an empty initial allocation table and two initial monitor passes. Never load the fixture into the operational project.

## Customer places

Master data, Customer places: an administrator presses Edit to say what a Wialon place is, whose it is and its free hours (`ct_30_customer_places.sql`, `public.ct_customer_place`). A wrong match can be corrected or removed. The answer is locked against the Wialon sync, open visits follow at once, and every change is in the audit log and `app.ct_journal`.

## Master data and assigning from an alert (ct_31, ct_32: live since 26 Dec 2026)

- `ct_master_data` / `ct_master_save`: trucks, drivers, trailers, clients, places, cargo and job types. Only `master_data` holders change them. Records are marked not active, never deleted. A From/To place can be linked to one or more Wialon places.
- `ct_assign_job`: a holder of `job_control` puts one truck on the running shift's allocation from an alert or an Ethos trip. It uses the normal allocation save, so the same conflict checks apply, and it can never change or remove what dispatch planned. `allocation_jobs.tracking_by/tracking_at` mark the job until dispatch completes it.
- One open journey case per truck; an allocation saved after the truck stopped also answers the case. When ct_32 is applied, older open journey cases of the same truck are closed as "Joined".
- Apply the two migrations before releasing the Worker: the workspace reads `tracking_by`.

## Storage and backup (ct_33: live since 26 Dec 2026)

- `ct-cleanup` runs nightly: job log 7 days, GPS and Ethos update logs 14 days. It touches nothing else.
- Staff and access → Storage and backup (administrators): space used, a warning from 70% of 500 MB, a reminder every 7 days, and the backup file.
- The file holds every table of `public` and `app` except the two update logs. Sign-in accounts and passwords are not in it. Tables staff write to are read at one moment; Ethos/Wialon copies and the change history are read in pages by key.
- `release/restore-backup.mjs` puts a file into a local database built from `migrations/`; `tests/database.mjs` proves the round trip.
- Remove a `backup_…` schema only after its file was downloaded and checked, and the owner agreed.

## Trucks still on earlier work (ct_34: live since 26 Dec 2026)

- Truck allocation lists trucks that are still busy when planning a date (`public/still-out.mjs`). Trucks on the road stay on their job and reach the next report by themselves.
- "Continue this job" puts an unfinished job on the new plan. `allocation_trucks.moved_to_line` links the two lines, so it counts as one unfinished job; removing it from the new plan opens the old one again.
- "Copy previous day" leaves out trucks that are on the road (repeated shunting is still copied).

## Whole-system test (`tests/whole/`, fixes in ct_35: not live yet)

- `server.mjs` runs the real pages, Worker code, staff service and all migrations with their access rules on a local Postgres. Only Supabase's web layer is stood in for. The browser has no network. `sample.mjs` holds the invented company.
- Three stories, each with its own database, 80 checks: `daily-work.mjs`, `tracking-and-admin.mjs`, `every-button.mjs`. Run with `TEST_DATABASE_URL`, `NODE_PATH=$(npm root -g)` and `CHROMIUM_PATH`; `SHOTS=<dir>` keeps pictures, `ONLY=<text>` runs matching checks.
- ct_35: a parked truck whose tracker sleeps keeps its customer clock; confirming a job file works; jobs keep the order they were entered in.
- Screens: the departure day stays answered after a load offloads on a later day, so a reopened day can close; plain words when the connection fails.

## Tracking shift queue — ct_36, pending deployment

Keep the tracking officer in Today and Alerts. Use Customer delays to confirm visits and Other reports to review the day. No new pages or external integrations are required.

1. On Today select the base, check GPS sync age and take the current shift. This claims unassigned cases and carries forward duty cases. A named handoff remains with its recipient. A shift claim does not count as an incident acknowledgement. One officer takes duty per base per operational shift.
2. Investigate urgent incidents first. Confirm the driver’s instructions and check the current allocation and Ethos file. A later assignment or supervisor permit answers only the chosen latest journey. Older journeys remain individually reviewable on the same truck card.
3. For confirmed GPS recovery, the monitor closes untouched signal incidents and journals the recovery. Officers retain escalated or investigated incidents for review. A successful fleet sync says nothing about the age of an individual truck’s position.
4. For a customer delay, verify arrival, activity, agreed free time and the contract stop event before billing. At changeover review outstanding calls, overdue cases and supervisor escalations.

Release order: verify the deployed schema against the migration history through ct_34, including earlier manually applied SQL. Preserve a recoverable backup. Apply only missing changes through ct_35 and then ct_36 transactionally before activating the matching Worker. The first monitor pass reconciles existing recovered gaps. Test a representative restore in isolation. Never replay earlier migrations blindly.

Pilot acceptance: for seven days have a tracking officer take each staffed shift, review unassigned cases, compare departures with allocation and Ethos records, and reconcile customer waits and the signed daily report with the supervisor. Resolve missing tracker links, base assignments and customer terms with operations.

## Daily fleet board (ct_37)

Apply migrations/ct_37_fleet.sql before deploying the Worker. The board uses the allocation page and base permissions. Each active truck counts once across all shifts and carried jobs. Current assignments take precedence over earlier work, then home base. For a missing home base the most recent allocation supplies the fallback.

Dispatch saves individual reasons separately from job drafts. In Yard / Available and No Job Available count as available for the day. All other reasons remain unavailable until an explicit release. Dates are reminders only. Save removals from the plan before recording downtime. A database trigger also guards assignment from outside the board. Unresolved handovers include loading shunts.

Saved fleet CSV uses persisted jobs. Reason history CSV includes the most recent 30 decisions per roster truck at that base through the selected date. The full event log remains in app.ct_fleet_event. Run tests/database.mjs and tests/whole/fleet.mjs against disposable local Postgres with the browser test dependencies.

## Resolve work in Shift closing (ct_38)

Save the shift report first. Confirm actual offloads for outstanding road journeys. Waiting to load, awaiting a gate pass and returning empty are continuing statuses. Use Resolve job on the truck in Shift closing for completion, supervisor cancellation or transfer to an assigned replacement. A completion requires a saved primary trip, time in the selected EAT shift, location, evidence and an answer about empty return. It never creates a second trip. Dispatch can release the truck away from the yard. Otherwise the fleet board holds it for clearance.

The receipt, first saved report and closure capture roster membership. Later work can add trucks. A resolution archives the selected assignment in place, preserves shift membership and records the decision. An allocation with saved work cannot be removed as a substitute for resolution. Reopening a shift does not undo a resolution. The legacy Finish RPC is disabled for staff. Check the migration on an isolated database with tests/database.mjs and tests/whole/daily-work.mjs before activating the matching Worker.

### Operating bases (Control Centre 11)
Apply ct_39_operating_base.sql after ct_38_shift_resolution.sql. Each new assignment records dispatch responsibility for its operating day and following days until another assignment or transfer. Prior job reports and truck home bases stay in place. Records start from existing active assignments, with home base as the fallback.

Use Shift closing to resolve ongoing work before another base takes over. For unallocated trucks use Transfer base with a reason. This requires edit access at both bases and keeps any availability hold. The allocation board shows saved totals for accessible bases separately from the draft plan. The GPS review hint uses a position at most 15 minutes old, below 5 km/h and within approximately 20 km of another base's city centre. Confirm with dispatch before acting. GPS never transfers responsibility.

### Unassigned trucks in reports (Control Centre 12)
Apply ct_40_unassigned_reports.sql after ct_39_operating_base.sql. Allocation and open shift reports use the saved daily fleet at the selected operating base. Closing a shift stores its unassigned trucks and reasons. Reopening and closing again refreshes that shift’s list. Earlier closures without snapshots show a labelled reconstruction. Unassigned rows have separate CSV fields and never create NIL entries or trips.

### Continuing work and counts (Control Centre 15)
Apply ct_41_reporting.sql after ct_40_unassigned_reports.sql. Today combines assignments and incoming work by truck ID. Daily road counts use distinct trucks with an open journey during the day. The report keeps shift entries separate and derives the same display for older signed versions without changing stored reports. Historical incoming work uses the handover before the selected operating day. A standing handover alone cannot authorise movement. Tracking flags that departure for dispatch review. Multiple open lines stay separate for investigation.

### Incoming handovers

Migration ct_42_trip_review.sql mirrors the existing production trip review. Apply ct_43_handover.sql next. When a shift has incoming work, staff can read reports immediately. Confirm the handover to enter reports, handle secondary work, confirm offloads, resolve jobs or close. Supervisors with shift entry and reopening access can record a reasoned override. The receipt retains the actor, time, reason and incoming trucks. Existing receipts remain valid. Whole-day bases and shifts without incoming work skip this step.
