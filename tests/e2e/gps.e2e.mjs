// End-to-end: GPS (Phase 2) on the allocation, shift report, Control page, Dashboard,
// waiting-time statement and Master data sites and clients. GPS rows are seeded here (the real ones
// come from the gps-sync Edge Function, which needs the Wialon token).
// LOCAL ONLY. Load tests/e2e/fixtures.sql then tests/e2e/shift-fixtures.sql first.
//
//   BASE_URL=http://localhost:8787 E2E_ADMIN_EMAIL=... E2E_ADMIN_PASSWORD=... E2E_DB_URL=postgres://... npm run test:e2e:gps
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
// a time today in Nairobi
const at = (hm) => `'${today} ${hm}:00+03'`;
const GEOFENCE = 990001;
const PLATES = ["KDX563S", "KDX572R", "KDA300F", "KDA301F"];

function cleanup() {
  sql(`delete from public.client_geofences where wialon_geofence_id = ${GEOFENCE};
       delete from public.gps_geofences where wialon_id = ${GEOFENCE};
       delete from public.site_visits where geofence_id = ${GEOFENCE};
       delete from public.gps_daily where truck_id in (select id from public.trucks where plate in (${PLATES.map((p) => `'${p}'`).join(",")}));
       delete from public.gps_events where truck_id in (select id from public.trucks where plate in (${PLATES.map((p) => `'${p}'`).join(",")}));
       delete from public.gps_last_position where truck_id in (select id from public.trucks where plate in (${PLATES.map((p) => `'${p}'`).join(",")}));`);
}

cleanup();
const id = (plate) => `(select id from public.trucks where plate = '${plate}')`;
PLATES.forEach((p, i) => sql(`update public.trucks set wialon_unit_id = coalesce(wialon_unit_id, '${99000001 + i}') where plate = '${p}'`));
sql(`insert into public.gps_daily (truck_id, date, km, max_speed) values
       (${id("KDX563S")}, '${today}', 210, 104), (${id("KDA300F")}, '${today}', 0.5, 0), (${id("KDA301F")}, '${today}', 54, 60);
     insert into public.gps_last_position (truck_id, at, lat, lon, place, speed) values
       (${id("KDA300F")}, now() - interval '10 minutes', -4.0597, 39.6523, 'Moi Avenue, Mombasa, Kenya', 0),
       (${id("KDX572R")}, now() - interval '9 hours', -4.05, 39.66, 'Shimanzi Road, Mombasa', 0);
     insert into public.gps_events (truck_id, kind, started_at, ended_at, minutes, max_speed, place, lat, lon) values
       (${id("KDX563S")}, 'speeding', ${at("10:15")}, ${at("10:17")}, 2, 104, 'Nairobi-Mombasa Road, Mariakani', -3.86, 39.47),
       (${id("KDX563S")}, 'speeding', ${at("10:40")}, ${at("10:41")}, 1, 86, 'Nairobi-Mombasa Road, Mazeras', -3.97, 39.55),
       (${id("KDX563S")}, 'long_stop', ${at("11:00")}, ${at("14:00")}, 180, null, 'Salgaa, Nakuru', -0.2, 35.8);
     insert into public.gps_geofences (wialon_id, name, site_type) values (${GEOFENCE}, 'CUST - E2E Steel', 'customer');
     insert into public.site_visits (truck_id, geofence_id, geofence_name, site_type, arrived_at, left_at, hours) values
       (${id("KDX563S")}, ${GEOFENCE}, 'CUST - E2E Steel', 'customer', ${at("01:00")}, ${at("08:30")}, 7.5);
     insert into public.gps_sync_log (mode, ok) values ('today', true);`);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 420, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1, acceptDownloads: true });
const page = await ctx.newPage();
const shot = (n) => SHOTS && page.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true });

try {
  await step("admin logs in", async () => {
    await page.goto(`${BASE}/login`);
    await page.getByRole("button", { name: "Log in with email instead" }).click();
    await page.fill("#identifier", ADMIN);
    await page.fill("#password", ADMIN_PW);
    await page.click("button[type=submit]");
    await page.waitForURL(`${BASE}/`);
    await page.getByRole("link", { name: /Control/ }).waitFor();
  });

  await step("Master data → Sites and clients: add the customer geofence to MSC", async () => {
    await page.goto(`${BASE}/admin/master`);
    await page.getByTestId("sites-link").click();
    await page.waitForURL(/\/admin\/master\/sites/);
    const msc = sql(`select id from public.clients where name = 'MSC'`);
    await page.getByLabel("Client", { exact: true }).selectOption(msc);
    await page.getByRole("button", { name: "Show" }).click();
    await page.waitForURL(new RegExp(`client=${msc}`));
    const add = page.getByTestId("add-client-site");
    await add.getByLabel("Add a site").selectOption({ label: "CUST - E2E Steel · customer" });
    await add.getByRole("button", { name: "Add site" }).click();
    await add.getByText("Site added.").waitFor();
    assert.equal(sql(`select c.name from public.client_geofences g join public.clients c on c.id = g.client_id where g.wialon_geofence_id = ${GEOFENCE}`), "MSC");
  });

  await step("allocation: km and last position per truck, and the GPS warnings", async () => {
    await page.goto(`${BASE}/allocation?date=${today}&base=mombasa`);
    const panel = page.getByRole("region", { name: "GPS checks" });
    await panel.getByText(/Moving with no allocation \(over 20 km\):\s*KDA301F\s54\skm/).waitFor();
    const line = page.getByRole("listitem", { name: "KDA300F" }).getByTestId("gps-line");
    assert.match(await line.innerText(), /0\.5 km today · Moi Avenue, Mombasa at \d\d:\d\d/);
    await shot("gps-01-allocation");
  });

  await step("shift report: GPS site visits during the shift", async () => {
    await page.goto(`${BASE}/shift?date=${today}&shift=1st&base=mombasa`);
    const visits = page.getByRole("region", { name: "KDX563S" }).getByTestId("gps-visits");
    assert.match(await visits.innerText(), /GPS: E2E Steel 01:00–08:30/);
  });

  await step("Control page: waiting time, moved without allocation, silent tracker, speeding, long stop, long visit", async () => {
    await page.goto(`${BASE}/control?date=${today}&base=mombasa`);
    await page.getByRole("region", { name: "Waiting time exceeded" }).getByText("KDX563S at MSC: 7.5 h, 4.5 h over").waitFor();
    await page.getByRole("region", { name: "Moved with no allocation" }).getByText("KDA301F").waitFor();
    await page.getByRole("region", { name: "Tracker silent over 6 hours" }).getByText("KDX572R").waitFor();
    const speed = page.getByRole("region", { name: "Speeding" });
    await speed.getByText("104 km/h at 10:15").waitFor();
    assert.match(await speed.locator("tbody tr").first().innerText(), /KDX563S\s+2\s+1/);
    await page.getByRole("region", { name: "Stops over 2 hours outside geofences" }).getByText("Salgaa, Nakuru").waitFor();
    await page.getByRole("region", { name: "Client visits over 8 hours" }).getByText("✓ none").waitFor();
    await shot("gps-02-control");
  });

  await step("Dashboard flags the waiting time", async () => {
    await page.goto(`${BASE}/dashboard?base=mombasa`);
    await page.getByRole("region", { name: "Waiting time exceeded" }).getByText("KDX563S at MSC: 7.5 h, 4.5 h over").waitFor();
  });

  await step("monthly statement for MSC: on screen, PDF and Excel", async () => {
    await page.goto(`${BASE}/control/statement`);
    await page.getByLabel("Client").selectOption({ label: "MSC" });
    await page.getByRole("button", { name: "Show" }).click();
    const st = page.getByRole("region", { name: "Statement" });
    await st.getByText(/1 visits · 7\.5 h on site · 4\.5 h over the free time/).waitFor();
    for (const [name, ext] of [["Download PDF", "pdf"], ["Download Excel", "xlsx"]]) {
      const [dl] = await Promise.all([page.waitForEvent("download"), st.getByRole("link", { name }).click()]);
      assert.match(dl.suggestedFilename(), new RegExp(`^waiting-time-msc-${today.slice(0, 7)}\\.${ext}$`));
    }
    await shot("gps-03-statement");
  });

  await step("client free hours in Master data change the waiting time", async () => {
    sql(`update public.clients set free_hours = 6 where name = 'MSC'`);
    await page.goto(`${BASE}/control?date=${today}&base=mombasa`);
    await page.getByRole("region", { name: "Waiting time exceeded" }).getByText("KDX563S at MSC: 7.5 h, 1.5 h over").waitFor();
  });

  console.log(`\n${passed} GPS e2e checks passed`);
} catch (e) {
  await shot("gps-failure");
  console.error(`  ✗ ${e.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  sql(`update public.clients set free_hours = 3 where name = 'MSC'`);
  cleanup();
}
