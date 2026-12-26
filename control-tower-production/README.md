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

Use the Control Tower directory as the working directory. Run the eight suites in tests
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
