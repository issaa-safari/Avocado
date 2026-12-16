// End-to-end: Job control. Ethos copies and GPS visits are seeded here (the real ones come from the
// ethos-sync and gps-sync Edge Functions). LOCAL ONLY. Load tests/e2e/fixtures.sql then
// tests/e2e/shift-fixtures.sql first. Run after 04:00 Nairobi time (the seeded job starts 3 hours ago).
//
//   BASE_URL=http://localhost:8787 E2E_ADMIN_EMAIL=... E2E_ADMIN_PASSWORD=... E2E_DB_URL=postgres://... npm run test:e2e:jobs
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
const { chromium } = await import("playwright").catch(() => createRequire(import.meta.url)("playwright"));

const BASE = process.env.BASE_URL ?? "http://localhost:8787";
const ADMIN = process.env.E2E_ADMIN_EMAIL;
const ADMIN_PW = process.env.E2E_ADMIN_PASSWORD;
const DB = process.env.E2E_DB_URL;
const SHOTS = process.env.E2E_SCREENSHOTS;
if (!ADMIN || !ADMIN_PW || !DB) throw new Error("Set E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD and E2E_DB_URL");

const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
let passed = 0;
const step = async (name, fn) => {
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
};
const sql = (q) => execFileSync("psql", [DB, "-v", "ON_ERROR_STOP=1", "-Atc", q], { encoding: "utf8" }).trim();
const ago = (min) => `now() - interval '${min} minutes'`;
const id = (plate) => `(select id from public.trucks where plate = '${plate}')`;
const YARD = 990101, CUST = 990102, LOAD = 990103;
const PLATES = ["KDX563S", "KDA301F"];
const plates = PLATES.map((p) => `'${p}'`).join(",");

function cleanup() {
  sql(`delete from public.site_visits where geofence_id in (${YARD}, ${CUST}, ${LOAD});
       delete from public.gps_geofences where wialon_id in (${YARD}, ${CUST}, ${LOAD});
       delete from public.gps_stops where truck_id in (select id from public.trucks where plate in (${plates}));
       delete from public.gps_trips where truck_id in (select id from public.trucks where plate in (${plates}));
       delete from public.ethos_delivery_notes where name like 'MAT-DN-2026-9%';
       delete from public.ethos_sales_orders where name like 'SAL-ORD-2026-9%';
       delete from public.ethos_sync_log where mode = 'e2e';
       update public.allocation_trucks set job_file = null where job_file like 'SAL-ORD-2026-9%';`);
}

cleanup();
PLATES.forEach((p, i) => sql(`update public.trucks set wialon_unit_id = coalesce(wialon_unit_id, '${99100001 + i}') where plate = '${p}'`));
// the e2e admin has Job control (given directly in the database, as the migration does for Issa)
sql(`update public.profiles set permissions = array_append(permissions, 'job_control')
      where id = (select id from auth.users where email = '${ADMIN}') and not 'job_control' = any (permissions)`);
sql(`insert into public.gps_geofences (wialon_id, name, site_type) values
       (${YARD}, 'YARD - E2E Shimanzi', 'yard'), (${CUST}, 'CUST - E2E Steel', 'customer'), (${LOAD}, 'PORT - E2E Berth', 'loading');
     insert into public.site_visits (truck_id, geofence_id, geofence_name, site_type, arrived_at, left_at, hours) values
       (${id("KDX563S")}, ${YARD}, 'YARD - E2E Shimanzi', 'yard', ${ago(300)}, ${ago(240)}, 1),
       (${id("KDX563S")}, ${CUST}, 'CUST - E2E Steel', 'customer', ${ago(180)}, ${ago(120)}, 1),
       (${id("KDA301F")}, ${YARD}, 'YARD - E2E Shimanzi', 'yard', ${ago(400)}, ${ago(200)}, 3.3),
       (${id("KDA301F")}, ${LOAD}, 'PORT - E2E Berth', 'loading', ${ago(150)}, ${ago(100)}, 0.8);
     select public.ethos_ingest(jsonb_build_object('run', jsonb_build_object('mode', 'e2e'), 'orders', jsonb_build_array(
       jsonb_build_object('name', 'SAL-ORD-2026-90001', 'docstatus', 1, 'status', 'To Deliver and Bill', 'customer_name', 'E2E Steel Ltd',
         'consignee', 'E2E STEEL', 'bl_number', 'E2EBL0001', 'job_location', 'Mombasa', 'created_at', (now() - interval '2 days')::text,
         'items', jsonb_build_array(jsonb_build_object('idx', 1, 'qty', 10, 'uom', 'Unit', 'delivered_qty', 4))),
       jsonb_build_object('name', 'SAL-ORD-2026-90002', 'docstatus', 1, 'status', 'To Deliver and Bill', 'customer_name', 'Old Cargo Ltd',
         'consignee', 'OLD CARGO', 'created_at', (now() - interval '45 days')::text),
       jsonb_build_object('name', 'SAL-ORD-2026-90003', 'docstatus', 1, 'status', 'To Deliver and Bill', 'customer_name', 'Idle Imports',
         'consignee', 'IDLE', 'created_at', (now() - interval '5 days')::text)),
       'notes', jsonb_build_array(
       jsonb_build_object('name', 'MAT-DN-2026-90001', 'docstatus', 1, 'status', 'To Bill', 'so_name', 'SAL-ORD-2026-90001', 'plate', 'KDA300F',
         'posting_date', (current_date - 5)::text, 'per_billed', 0, 'customer_name', 'E2E Steel Ltd', 'slip_refs', '07401'))));`);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 420, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
const page = await ctx.newPage();
const shot = (n, p = page) => SHOTS && p.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true });

try {
  await step("admin with Job control logs in and sees the alert count on the home screen", async () => {
    await page.goto(`${BASE}/login`);
    await page.getByRole("button", { name: "Log in with email instead" }).click();
    await page.fill("#identifier", ADMIN);
    await page.fill("#password", ADMIN_PW);
    await page.click("button[type=submit]");
    await page.waitForURL(`${BASE}/`);
    const tile = page.getByTestId("job-control-tile");
    await tile.getByText(/\d+ to check/).waitFor();
    await shot("jobs-01-home");
  });

  await step("/jobs: unauthorised job, no Job File, file with no truck, not invoiced, old jobs", async () => {
    await page.goto(`${BASE}/jobs`);
    await page.getByRole("region", { name: "Unauthorised" }).getByText("KDA301F").waitFor();
    const nf = page.getByRole("region", { name: "No Job File" });
    await nf.getByText("KDX563S").waitFor();
    assert.match(await nf.innerText(), /AMBER|RED/);
    await page.getByRole("region", { name: "Job File, no truck" }).getByText("SAL-ORD-2026-90003").waitFor();
    await page.getByRole("region", { name: "Delivered, not invoiced" }).getByText("SAL-ORD-2026-90001").waitFor();
    const active = page.getByRole("region", { name: "Active Job Files" });
    await active.getByText("4 of 10 Unit · 6 left").waitFor();
    assert.equal(await active.getByText("SAL-ORD-2026-90002").count(), 0, "old file is not active");
    await page.getByText(/Old jobs to close \(\d+\)/).click();
    await page.getByText("SAL-ORD-2026-90002").waitFor();
    await shot("jobs-02-page");
  });

  await step("allocation: add the Job File by searching the consignee; it is logged", async () => {
    await page.goto(`${BASE}/allocation?date=${today}&base=mombasa`);
    const row = page.getByTestId("job-file-KDX563S");
    await row.getByText("No job file yet").waitFor();
    await row.getByRole("button", { name: "Add Job File" }).click();
    await shot("jobs-03-picker-empty");
    await row.getByLabel(/Search Job File/).fill("e2e steel");
    await row.getByRole("button", { name: /SAL-ORD-2026-90001/ }).waitFor();
    await shot("jobs-04-picker-search");
    await row.getByRole("button", { name: /SAL-ORD-2026-90001/ }).click();
    await page.getByTestId("job-file-KDX563S").getByText("SAL-ORD-2026-90001").waitFor();
    // the other truck on the job got it too (box ticked by default)
    await page.getByTestId("job-file-KDX572R").getByText("SAL-ORD-2026-90001").waitFor();
    assert.match(
      sql(`select string_agg(detail, ' | ' order by detail) from public.allocation_changes where kind = 'job_file_changed' and date = '${today}'`),
      /KDX563S: Job File none → SAL-ORD-2026-90001/,
    );
    await shot("jobs-05-allocation");
  });

  await step("/jobs: the truck is no longer flagged and shows on its file", async () => {
    await page.goto(`${BASE}/jobs`);
    assert.equal(await page.getByRole("region", { name: "No Job File" }).getByText("KDX563S").count(), 0);
    await page.getByRole("region", { name: "Active Job Files" }).getByText("KDX563S").first().waitFor();
  });

  await step("someone without Job control can't open /jobs and has no tile", async () => {
    sql(`update public.profiles set permissions = array_remove(permissions, 'job_control') where id = (select id from auth.users where email = '${ADMIN}')`);
    await page.goto(`${BASE}/jobs`);
    await page.waitForURL(/denied=1/);
    assert.equal(await page.getByTestId("job-control-tile").count(), 0);
  });

  console.log(`\n${passed} Job control e2e checks passed`);
} catch (e) {
  await shot("jobs-failure");
  console.error(`  ✗ ${e.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  cleanup();
}
