# Changelog

All notable changes to ops.autotrucks.co.ke. Dates are dd/mm/yyyy.

## Android app (22/12/2026, on the branch, not live yet)

### Added
- `android/`: an APK staff can install without the Play Store. It opens ops.autotrucks.co.ke full screen.
- `/.well-known/assetlinks.json` (public): lets Android trust the app and hide the address bar.

## Geofence gaps (17/12/2026)

### Added
- **/gaps** (dashboard or users permission; home tile and a link on Control): stops of 30 min+ outside known sites
  (the same rule as Job control's "30-min stop") and 2-hour long stops, grouped when within 300 m, ranked by
  truck-hours, last 3 / 7 / 14 / 30 days, per base of the trucks. Each place: trucks, stops, hours, days, last seen,
  trucks there now, distance to the nearest known site, and a suggestion: **New** (radius from the spread),
  **Bigger** (within 500 m of a known site) or **Site type** (inside a geofence that isn't a known site, e.g. the
  Mlolongo weighbridges). Directions link, map (Leaflet from its CDN, OpenStreetMap), **Ignore** with a reason.
  Also lists duplicate geofences (one wholly inside another) and geofences Wialon no longer sends. Limits in
  `GAPS` (`src/lib/geofence-gaps.ts`).
- `gps_geofences` keeps each geofence's shape (circle centre and radius, polygon / line points); the GPS sync asks
  Wialon for shapes (`get_zone_data` flags 0x1f) and sends them. A run without shapes keeps the stored ones.
- `gps_gap_ignores`: ignored places with who and why (RLS: read for active users, add / remove with dashboard or
  users; audited).
- Tests: 12 unit tests, 6 database tests. Migration applied to production and gps-sync deployed (v6) on 17/12/2026.

## Job control (16/12/2026, on the branch, not live yet)

### Added
- **Job Files**: each allocated truck has a Job File (Ethos Sales Order, SAL-ORD-…) or "No job file yet". Dispatchers
  search open files by number, customer, consignee or BL and set one truck or the whole job; every change is logged.
- **Ethos copy** (Edge Function `ethos-sync`, GET only, every 30 min, changed records only): Sales Orders with item
  quantities and Ethos's delivered quantity, Delivery Notes and Delivery Trips. No rates, amounts or totals.
  Readable only with the new `job_control` permission; not in the audit log.
- **/jobs** (job_control only) and a count on the home screen: unauthorised jobs, no Job File (amber/red), wrong Job
  File, no delivery note, client delay, truck not used, Job File with no truck, slip not in Ethos, delivered not
  invoiced (from 01/12, by Job File; older ones listed separately), active Job Files with delivered vs remaining,
  old jobs to close, trucks without GPS.
- **Job start / end from GPS**: start = left the yard, then reached a customer, loading site or border, or stopped
  30 min outside known sites ("Nairobi" doesn't count), or drove 50 km. End = yard after the customer, back at the
  starting yard, or allocated to a new job. A delivery note doesn't end a job. Limits in `src/lib/job-control-settings.ts`.
- **job_control permission**: not in the Admin preset; only someone who has it can give it or take it away
  (checked in the database). Given to Issa only.
- GPS sync also stores stops of 30 min+ (`gps_stops`) and trips with km (`gps_trips`); the 2-hour long-stop report is unchanged.

## GPS phase 2: Wialon sync, Control page, waiting time (14/12/2026)

### Added
- **GPS sync** (Supabase Edge Function `gps-sync`, run by pg_cron): last positions every 15 minutes; today's km,
  driving / engine / idle hours, top speed, first and last move, night km (20:00–05:00), site visits, speeding and
  stops over 2 hours every hour at :05; the whole previous day at 00:30 Nairobi. Backfilled from 01/12/2026.
- New tables (RLS + audit like the others, written only by the sync): `gps_daily`, `site_visits`, `gps_events`
  (speeding, long stops), `gps_last_position`, `gps_geofences`, `client_geofences`, `gps_sync_log`.
  Visits split at midnight or by a short GPS gap are merged; visits under 15 minutes are dropped.
- **Allocation**: km and last position under each truck; warnings for allocated trucks under 2 km (from 12:00)
  and trucks over 20 km with no allocation.
- **Shift report**: GPS site visits during the shift per truck; arrival suggestion for trips on the road.
- **Control** page (Dashboard or Users permission): waiting time exceeded, moved with no allocation, allocated
  and didn't move, tracker silent over 6 h, speeding over 80 / 100 km/h, stops over 2 h outside geofences, client
  visits over 8 h.
- **Waiting time**: `clients.free_hours` (default 3, set in Master data → Clients); flags on Control and Dashboard;
  monthly per-client statement as PDF and Excel; Master data → Clients → GPS sites links geofences to clients.
- `wialon-check` function: admin-only connection test.

### Not done (by request)
- Fuel and revenue / rates.

## GPS phase 1: trucks linked to Wialon (14/12/2026)

### Added
- 81 trucks are linked to their GPS unit in Wialon (`trucks.wialon_unit_id`, from Operations' list).
  One unit per truck (`trucks_wialon_unit_uniq`); the ID must be Wialon's number.
- **No GPS** badge next to a truck with no unit: allocation (form and saved view), shift report cards,
  dashboard and Master data.
- Master data → Trucks: a **GPS unit (Wialon ID)** field, and the unit shown under each truck.
- Not linked yet (no unit in the list): KDK118K, KDK679K, KDV650V, KDV652V, KDV653V, KDV654V, KDW573R, KDX574R.

## A status for each truck (10/12/2026)

### Added
- **Each truck on a job has its own status**, so one truck can be *Arrived* while the rest of the job is still
  *On Way*. On the saved allocation, each truck has a status picker ("Same as job" by default); in the form it is
  *Truck status*. Changes are logged ("KDX565S: On Way → Arrived") and go in the WhatsApp update. No reason asked.
- New status **Arrived**, between On Way and Offloaded.
- Changing the job's status sets it for every truck of the job again.
- Allocation PDF: a STATUS column; WhatsApp text: the truck's own status after the driver. Dashboard and
  History / Excel (*Truck status*) show each truck's status.
- Database: `allocation_trucks.truck_status_id` (null = the job's), `public.set_truck_status`.

## Copy the previous shift's allocation (10/12/2026)

### Added
- **A new shift allocation offers to copy the one before it**, e.g. *Copy the 1st shift allocation (5 jobs, 30 trucks)*
  on the 2nd shift. The 1st shift copies today's whole-day allocation, else last night's 3rd shift. Copies within the
  same day keep each job's status (On Way stays On Way); copies from yesterday start as Allocated. Change only what moved.

## Whole-day shift report for Nairobi and Naivasha (10/12/2026)

### Changed
- **Nairobi and Naivasha have a shift report again: one for the whole day**, with every allocated truck (transport,
  loading, shunting, yard, standby). Close needs trips or NIL for each. Reopen, the PDF / WhatsApp
  (*Nairobi whole day report*) and trips on the road work as at Mombasa.
- Mombasa is unchanged: 1st, 2nd and 3rd shift, shunting trucks only.
- The Shift report tile shows for every base again.
- Database: `app.shift_ok` / `app.shift_hint` (Mombasa: 1st / 2nd / 3rd; other bases: `Day` = whole day);
  `unreported_trucks` waits for every allocated truck at bases without shifts.

## Trips still on the road (10/12/2026)

### Added
- **Still on the road** tick box on each shift report line, for a trip that hasn't reached its destination when
  the shift ends. It counts 0 there and the truck shows *🚚 On the road*, which counts as reported for Close shift.
- Every later shift report at the base shows it (*On the road since 09/12 1st shift*) with an **Arrived** button.
  Arrived moves the trip into that shift, where its trips, units and weight count; it keeps the allocation (client)
  it left on and remembers where it left from.
- Shift PDF / WhatsApp show *On road* instead of NIL; the dashboard has an *On the road* flag instead of
  *No shift report* / *0 trips* / *Idle*; History and downloads have *On the road*, *Left on* and *Arrived at* columns.
- Database: `trip_lines.on_road`, `road_trips / road_units / road_weight_t`, `started_date / started_shift`,
  `arrived_at / arrived_by_name`; `public.road_trips`, `public.mark_trip_arrived`, `app.shift_key`.

## Permissions per person (10/12/2026)

### Changed
- **Users get permissions, not a fixed role.** The Users screen has tick boxes: view allocations, enter and change
  allocations, enter trips, close the shift, reopen a closed shift, reports, dashboard, history and downloads, master
  data, users, and **Any date**. The old roles (Admin, Manager, Dispatcher, Shift clerk) are presets that tick the boxes.
- **Bases per person:** one or more bases, or All bases. People with several bases get a base picker on the
  allocation, shift and reports screens.
- Someone with **View allocations** only sees the saved allocation without the change buttons.
- Existing users keep exactly what they could do: admins and managers get All bases, others their own base.
- The users list shows each person's preset (or number of permissions) and bases.
- Database: `profiles.permissions`, `profiles.bases`, `profiles.all_bases`; helpers `app.has_perm`, `app.base_ok`;
  every rule (row security, close / reopen shift, merge, reports) now checks permissions.

## Allocations per shift (Mombasa) (10/12/2026)

### Added
- **Whole day or per shift.** At Mombasa the allocation screen has **Whole day · 1st · 2nd · 3rd**. Operations can
  allocate once for the day, or again before each shift (allocation → shift report → allocation → shift report).
  A new shift's allocation starts empty; a ✓ marks the allocations the day already has.
- A shift report works to **its shift's allocation**, else the whole day's, else the latest earlier shift's. The shift
  screen says which (*Trucks from the 2nd shift allocation*). Close shift, the shift PDF and *Add to allocation* follow
  the same allocation. Trips reported before their shift's allocation was saved are linked to it when it is saved.
- Allocation PDF / WhatsApp for one shift (*Mombasa 2nd shift allocation*), also from the Reports page.
- History and downloads: an *Allocation* column (Whole day / 1st shift …).
- Database: `allocation_jobs.slot` / `allocation_trucks.slot`, `allocation_saves` per slot, `app.effective_slot`;
  truck, driver and trailer are unique per date and slot, and never at two bases the same day.

### Changed
- Shifts are **1st, 2nd and 3rd** only (Day and Night are no longer offered). Before 10:00 the shift screen opens on
  last night's 3rd shift, then today's 1st, from 19:00 today's 2nd.

## Shift reports for Mombasa shunting only (10/12/2026)

### Changed
- **Shift reports are only for Mombasa shunting.** The shift screen lists only trucks on shunting jobs (Container,
  Coil, Fertilizer, Billets, Packages Shunting); transport, yard and standby trucks are left out of the list, the
  *N of M* bar, **Close shift** and the shift PDF.
- Nairobi and Naivasha staff no longer see the **Shift report** tile; the Reports page offers shift reports for
  Mombasa only. The database refuses a shift report for a base without shifts.
- **Add to allocation** on the shift screen offers only shunting jobs.

### Added
- Job type **Packages Shunting** (National Cement packages).
- Database: `bases.has_shifts` (Mombasa only), `app.base_has_shifts`, trigger `shift_base_check`;
  `unreported_trucks` and `close_shift` count shunting trucks only.

## Phase 5b – Allocation changes with reasons, closing the shift (06/12/2026)

### Added
- **Saved allocation is locked**: after saving, the day shows as a read-only list with *Last saved … by …*.
  Per truck **Change** (truck / driver / trailer) and **Take off**; per job **→ next status** in one tap and
  **Cancel job**.
- **Reasons for changes**: replacing or taking off a truck, changing a driver or trailer (not filling in an empty one)
  and cancelling a job ask *Breakdown · Driver absent · Client changed plan · Moved to another job · Wrong entry ·
  Other*. The database refuses these changes without a reason. *Wrong entry* is not counted as a change of plan.
- **Change log** per job (what, why, who, when), and **Changed after sharing – send update**: a WhatsApp message
  with only the changes since the PDF was made.
- **Copy yesterday's allocation** when the day is still empty.
- **Shift report**: progress bar (*N of M allocated trucks reported*); **NIL – didn't work** asks why
  (*Breakdown · No cargo · Waiting at port · Driver absent · Other*); NIL reasons show in the PDF, the WhatsApp
  message, History and the downloads.
- **Close shift**: lists trucks not reported yet; once closed the report is locked (also in the database) and the
  PDF can be made. A dispatcher of the base or an admin can **reopen** it with a reason.
- **Add to allocation** (dispatcher / admin) for a truck that reported trips without being allocated; its trips are
  linked to the job.
- History: *NIL reason* and *Why changed* columns.
- Database: tables `allocation_changes`, `allocation_saves`; `allocation_trucks.change_reason`;
  `shift_reports.closed_*` / `reopen*`; `trip_lines.nil_reason`; functions `set_job_status`, `add_truck_to_job`,
  `close_shift`, `reopen_shift`.

### Changed
- Allocation screen: the date and base boxes have their own row (they overlapped on iPhone); the date shows the
  weekday and dd/mm/yyyy; footer reads *1 job · 2 trucks*; a truck with no driver or trailer gets a gentle reminder.
- The shift PDF is made after closing the shift.

### Tests
- 115 database tests (12 new: reasons, change log, job status, add to allocation, close / reopen, NIL reasons) on
  PostgreSQL 16 and the Supabase stack; 72 unit tests; end-to-end: allocation 14, shift 14, reports 8,
  dashboard 8.

## Phase 5 – Dashboard, history, exports, master data (06/12/2026)

### Added
- **Dashboard** (`/dashboard`, admins and managers): fleet status for any day and base with the four flags
  *No shift report* (shunting jobs only), *Allocated, 0 trips*, *Trips but not allocated* and *Idle 2+ days*,
  summary tiles, and trends for 7–90 days: trips per day, idle trucks per day, trucks allocated per day,
  changes of plan per day, trips per truck and per client. Every chart has a hover tooltip and a table view.
- **History** (`/history`, admins and managers): search trips or allocations by dates, base, truck, driver,
  client and DN / gate pass / container / remarks. **Excel (.xlsx)** and **CSV** downloads of every matching row
  (dd/mm/yyyy dates, frozen bold header; text that looks like a spreadsheet formula is never run).
- **Master data** (`/admin/master`, admins): trucks, trailers, drivers, clients, places and cargo types. Add, edit,
  hide / show, mark *Added by staff* values as checked, and **merge duplicates** (e.g. *Charles Lenjo* → *Charles
  Lejo*). Likely duplicates are suggested. A merge moves every allocation, trip and usual driver / trailer to the
  kept value; the duplicate is kept hidden so history and the audit log stay complete.
- Home screen: Dashboard and History tiles; admins see **Master data – N to check**.
- Database: `fleet_status`, `dashboard_trends`, `merge_master`, views `history_trips` / `history_allocations`
  (they follow each user's access rules) and date indexes.
- Tests: 11 database tests (each flag, trends, merges, who may use them), 16 unit tests (charts scale,
  CSV/Excel, filters, duplicate spotting), 8 end-to-end checks.

## Change (06/12/2026)
- Rule 7 now also covers the **3rd shift** (Mombasa shifts: 1st 06:00–15:00, 2nd 15:30–23:00, 3rd 23:00–05:30).
  A 3rd shift report posted in the morning belongs to the day the shift started, like Night.

## Phase 4 – PDF report + WhatsApp share (06/12/2026)

### Added
- **Report & share** panel on the Allocation and Shift report screens (it comes up after saving an allocation) and a
  **Reports** page (home screen) for any day you can see: allocation or shift report, base (admins and managers).
- **PDF made on the server** (A4, grouped by job, totals, "trucks not allocated" for the base; shift reports show
  trips, units, gate passes, containers, tonnes, NIL, "not reported" and "not on allocation"). Built with pdf-lib
  so it runs on Cloudflare Workers.
- PDFs are kept in a private Supabase Storage bucket (`reports`). Each report gets a short link
  `ops.autotrucks.co.ke/r/…` that opens the PDF without logging in for **7 days**, then says the link has expired.
- **Share PDF (WhatsApp…)**: on phones the PDF file itself goes to the share sheet; you pick the WhatsApp group.
  **Send as WhatsApp message**: opens WhatsApp with the allocation / shift report as text in our usual style
  (bold headings, one line per truck, totals) plus the PDF link. Also **Open PDF** and **Copy text**.
  WhatsApp groups can't be posted to automatically without the WhatsApp Business API, so sharing stays manual.
- Managers can now make reports for any base.
- Tests: 9 new unit tests (PDF + WhatsApp text), 6 new database tests (who may make reports, 7-day links),
  8 new end-to-end checks (including the link working logged out and expiring).

## Phase 3 – Shift report (06/12/2026)

### Added
- **Shift report** screen (`/shift`) for clerks, dispatchers and admins, built for phones. Pick the date and shift
  (1st / 2nd / 3rd / Day / Night); the list starts with the trucks allocated that day for the base, showing driver,
  trailer, client / vessel and route (rule 9). Each truck is saved on its own, so a weak signal loses at most one
  truck and two clerks can fill the same shift.
- Per truck: trips (0 = NIL, or the **NIL** button), DN / gate pass, container no., weight, remarks, and
  "+ Another gate pass" for more lines. Trucks already reported show as ✓ done with their totals.
- Rule 4 on the server: a DN / gate pass number can only ever be used once — "7276 was used on 16/11 for KDV655V
  (Day shift)." — even for days the clerk can't see. Spaces, dashes and capitals are ignored.
- Rule 5 on the server: the same container on the same truck for the same client in the last 2 days asks
  "Container … was already reported for KDX563S on 05/12 (Night shift). Count it again?"
- Rule 7: night shift reports belong to the day the shift started. Before 12:00 the screen opens on last night's
  report; the server refuses a "Night" report for today before 12:00.
- Rule 8: containers → trips = containers; coils → trips as typed, units = coils; fertilizer → bags, loads worked
  out (1120 / 1280 bags = 2) unless the clerk changes them. Bag counts vary, so an unusual number of bags per load
  (under 500 or over 700) asks the clerk to check the loads against the gate passes.
- "Add other truck" for a truck that isn't on the allocation; it is saved and flagged **Not on allocation**.
- Unsaved typing is kept on the phone and restored after a reload.
- Tests: 25 new database tests (84 in total), 10 new unit tests (38), 11 new end-to-end checks (28 in total).

### Fixed
- Admin home: clear **Admin** section; login: "Log in with email instead" (phones showed a number-only keypad).

## Phase 2 – Allocation screen (06/12/2026)

### Added
- **Allocation** screen (`/allocation`) for dispatchers and admins, built for phones: one job card per
  job (job type, status, client, vessel, cargo, from → to, note) with any number of trucks under it.
  Search-as-you-type pickers for every list.
- Picking a truck fills in its usual trailer and driver.
- Typing a plate that isn't in the fleet suggests the closest one ("KDX672R isn't in the fleet. Did you
  mean KDX572R?") or adds it as a new truck (flagged **added by staff**). Same for trailers, drivers
  (first name only needs a confirm), clients, places and cargo types.
- Rule 1/2 on the server: a truck already on any list today gets "Change of plan? KDX563S is already on
  HANANN INVESTMENT COMPANY LTD → NAIVASHA ICD. Move it?". Yes moves it; the old line is kept as
  **replaced** and linked to the new one (history is never deleted).
- Rule 3 on the server: a driver or trailer can't be on two trucks on the same day.
- The whole day's list saves in one go (`save_allocations` database function); removed trucks are kept
  as replaced, removed jobs become **Cancelled**. Everything goes to the audit log.
- Unsaved changes are kept on the phone (draft) and offered back after a reload or lost signal.
- "Trucks not allocated" list for the base; admins can switch base and any date, staff yesterday → tomorrow.
- Tests: 59 database tests (20 new for allocations), 28 unit tests, 9 end-to-end browser checks.

## Phase 1 – Foundation (06/12/2026)

### Added
- Next.js 16 (App Router, TypeScript, Tailwind) app, built for Cloudflare Workers with OpenNext.
- Supabase database migrations (`supabase/migrations`):
  - bases, user profiles and roles (admin, manager, dispatcher, clerk)
  - master data: trucks, trailers, drivers, clients, places, job types, cargo types, statuses
  - daily work: allocation jobs + trucks, shift reports + trip lines, generated reports
  - audit log of every insert/update/delete (who, when, old value, new value)
- Row Level Security: staff see only today and yesterday; admin/manager see all history.
- Rules enforced in the database from day one: one active allocation per truck per day (all bases),
  one driver / one trailer per truck per day, DN / gate pass numbers unique forever, plate normalisation
  ("kdx 566 s" → KDX566S), staff-added master data flagged for review, first-name-only drivers flagged.
- Seed data: bases, job types, cargo types, statuses, clients, places.
- Login with phone number (or email) + password; no public sign-up.
- Admin "Users" page: add staff, change role/base, deactivate, reset password.
- `npm run create-admin` to create the first admin.
- Installable web app (manifest, icons, service worker with offline page).
- Tests: 39 database/RLS tests, 23 unit tests, 8 end-to-end browser checks.
- Live at https://ops.autotrucks.co.ke (Cloudflare Worker `autotrucks-ops`, Supabase project "Auto").
  Every push to `main` (and the current development branch) deploys via `.github/workflows/deploy.yml`.
