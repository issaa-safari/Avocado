// End-to-end: Phase 5 dashboard, history + export, master data review and merge.
// LOCAL ONLY. Load tests/e2e/fixtures.sql then tests/e2e/shift-fixtures.sql first.
//
//   BASE_URL=http://localhost:8787 E2E_ADMIN_EMAIL=... E2E_ADMIN_PASSWORD=... E2E_DB_URL=postgres://... npm run test:e2e:dashboard
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const { chromium } = await import("playwright").catch(() => createRequire(import.meta.url)("playwright"));

const BASE = process.env.BASE_URL ?? "http://localhost:8787";
const ADMIN = process.env.E2E_ADMIN_EMAIL;
const ADMIN_PW = process.env.E2E_ADMIN_PASSWORD;
const DB = process.env.E2E_DB_URL;
const SHOTS = process.env.E2E_SCREENSHOTS;
if (!ADMIN || !ADMIN_PW || !DB) throw new Error("Set E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD and E2E_DB_URL");

const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const addDays = (iso, n) => new Date(Date.parse(iso) + n * 86400_000).toISOString().slice(0, 10);
const phone = "07" + String(Math.floor(10000000 + Math.random() * 89999999));
const pw = "clerk-pass-" + Math.random().toString(36).slice(2, 8);
let passed = 0;
const step = async (name, fn) => {
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
};
const sql = (q) => execFileSync("psql", [DB, "-Atc", q], { encoding: "utf8" }).trim();

// Master data to review: a staff typo of an existing driver, used on an old allocation.
const tag = Math.random().toString(36).slice(2, 6).toUpperCase();
const RIGHT = `Charles Lejo ${tag}`;
const TYPO = `Charles Lenjo ${tag}`;
sql(`insert into public.drivers (full_name) values ('${RIGHT}')`);
const typoId = sql(`insert into public.drivers (full_name, added_by_staff) values ('${TYPO}', true) returning id`).split("\n")[0];
sql(`delete from public.allocation_jobs where date = '${addDays(today, -30)}' and base_id = 'naivasha'`); // an earlier run's
const oldJob = sql(
  `insert into public.allocation_jobs (date, base_id, client_id) values ('${addDays(today, -30)}', 'naivasha', (select id from public.clients where name = 'MSC')) returning id`,
).split("\n")[0];
const oldAlloc = sql(
  `insert into public.allocation_trucks (job_id, truck_id, driver_id) values ('${oldJob}', (select id from public.trucks where plate = 'KDA300F'), '${typoId}') returning id`,
).split("\n")[0];
const CLIENT = `Bollore ${tag}`;
sql(`insert into public.clients (name, added_by_staff) values ('${CLIENT}', true)`);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1, acceptDownloads: true });
const page = await ctx.newPage();
const shot = (n) => SHOTS && page.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true });

async function login(id, password) {
  await page.goto(`${BASE}/login`);
  if (id.includes("@")) await page.getByRole("button", { name: "Log in with email instead" }).click();
  await page.fill("#identifier", id);
  await page.fill("#password", password);
  await page.click("button[type=submit]");
  await page.waitForURL(`${BASE}/`);
}

try {
  await step("admin home links to the dashboard, history and master data (with a count to check)", async () => {
    await login(ADMIN, ADMIN_PW);
    await page.getByRole("link", { name: /Dashboard/ }).waitFor();
    await page.getByRole("link", { name: /History/ }).waitFor();
    await page.getByRole("link", { name: /Master data.*to check/ }).waitFor();
  });

  await step("dashboard: today's Mombasa shunting trucks with no shift report are flagged", async () => {
    await page.goto(`${BASE}/dashboard?base=mombasa`);
    const chip = page.getByRole("navigation", { name: "Flags" }).getByRole("link", { name: /No shift report \(\d+\)/ });
    const n = Number((await chip.innerText()).match(/\((\d+)\)/)[1]);
    assert.ok(n >= 3, `expected 3+ trucks without a report, got ${n}`);
    await chip.click();
    await page.waitForURL(/flag=no_shift_report/);
    for (const plate of ["KDX563S", "KDX572R", "KDA300F"]) await page.getByRole("link", { name: plate, exact: true }).waitFor();
    await page.getByText("On a shunting job but no shift report line for the day.").waitFor();
    await shot("dash-01-fleet");
  });

  await step("dashboard: trends charts with hover tooltips and a table view", async () => {
    await page.goto(`${BASE}/dashboard?range=7`);
    const charts = page.locator("figure svg[role=img]");
    assert.equal(await charts.count(), 4);
    assert.equal(await charts.first().locator("g > title").count(), 7); // one tooltip per day
    await page.getByText("Show as table").first().click();
    await page.locator("figure table").first().getByRole("row").nth(7).waitFor(); // header + 7 days
    await shot("dash-02-trends");
  });

  await step("history: find gate pass 7276 and download it as Excel and CSV", async () => {
    await page.goto(`${BASE}/history`);
    await page.fill("#from", addDays(today, -14));
    await page.fill("#q", "7276");
    await page.getByRole("button", { name: "Search" }).click();
    await page.getByRole("status").filter({ hasText: "1 row." }).waitFor();
    await page.getByRole("cell", { name: "KDV655V" }).waitFor();
    const [xlsx] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download Excel" }).click()]);
    assert.match(xlsx.suggestedFilename(), /^AutoTrucks-trips-.*\.xlsx$/);
    assert.equal(readFileSync(await xlsx.path()).subarray(0, 2).toString(), "PK"); // a zip, as .xlsx files are
    const [csv] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download CSV" }).click()]);
    const text = readFileSync(await csv.path(), "utf8");
    assert.ok(text.startsWith("﻿Date,Shift,Base,Truck"), text.slice(0, 60));
    assert.match(text, /\d\d\/\d\d\/\d{4},Day,Nairobi,KDV655V,.*,7276,/);
    await shot("dash-03-history");
  });

  await step("history: switch to the allocations tab, filters kept", async () => {
    await page.getByRole("link", { name: "Allocations" }).click();
    await page.waitForURL(/kind=allocations/);
    await page.getByRole("button", { name: "Search" }).waitFor();
  });

  await step("master data: a staff typo is spotted and merged into the right driver", async () => {
    await page.goto(`${BASE}/admin/master?list=driver`);
    const row = page.getByRole("listitem", { name: TYPO });
    await row.getByText(`Looks like: ${RIGHT}`).waitFor();
    await row.getByRole("button", { name: "Merge…" }).click();
    await row.getByRole("button", { name: `Merge into ${RIGHT}` }).click();
    await page.getByRole("status").filter({ hasText: "Merged. 1 record moved." }).waitFor();
    assert.equal(sql(`select d.full_name from public.allocation_trucks a join public.drivers d on d.id = a.driver_id where a.id = '${oldAlloc}'`), RIGHT);
    assert.equal(sql(`select active::text || ' ' || (merged_into_id is not null)::text from public.drivers where id = '${typoId}'`), "false true");
    await shot("dash-04-merged");
  });

  await step("master data: mark a new client as correct; add a truck", async () => {
    await page.goto(`${BASE}/admin/master?list=client`);
    await page.getByRole("listitem", { name: CLIENT }).getByRole("button", { name: "✓ Correct" }).click();
    await page.getByRole("status").filter({ hasText: "Marked as checked." }).waitFor();
    assert.equal(sql(`select added_by_staff::text from public.clients where name = '${CLIENT}'`), "false");

    await page.goto(`${BASE}/admin/master?list=truck&review=0`);
    sql(`delete from public.trucks where plate = 'KZZ901A'`);
    await page.getByText("+ Add a truck").click();
    await page.locator("form [name=name]").first().fill("kzz 901 a");
    await page.locator("form [name=ownership]").first().selectOption("hired");
    await page.getByRole("button", { name: "Add truck" }).click();
    await page.getByText("KZZ901A added.").waitFor();
    assert.equal(sql(`select ownership from public.trucks where plate = 'KZZ901A'`), "hired");
  });

  await step("staff can't open the dashboard, history, exports or master data", async () => {
    await page.goto(`${BASE}/admin/users`);
    const form = page.locator("section.card form").first();
    await form.locator("[name=full_name]").fill("E2E Dash Clerk");
    await form.locator("[name=phone]").fill(phone);
    await form.locator("[name=role]").selectOption("clerk");
    await form.locator("[name=base_id]").selectOption("mombasa");
    await form.locator("[name=password]").fill(pw);
    await form.locator("button").click();
    await page.getByText("E2E Dash Clerk added").waitFor();
    await page.getByRole("button", { name: "Log out" }).click();
    await page.waitForURL(/login/);
    await login(phone, pw);
    assert.equal(await page.getByRole("link", { name: /Dashboard/ }).count(), 0);
    for (const path of ["/dashboard", "/history", "/admin/master"]) {
      await page.goto(`${BASE}${path}`);
      await page.waitForURL(/denied=1/);
    }
    const res = await page.request.get(`${BASE}/history/export?format=csv`, { maxRedirects: 0 });
    assert.notEqual(res.status(), 200);
  });

  console.log(`\n${passed} dashboard e2e checks passed`);
} catch (e) {
  await shot("dash-failure");
  console.error(`  ✗ ${e.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  sql(`delete from public.trucks where plate = 'KZZ901A' and not exists (select 1 from public.allocation_trucks where truck_id = trucks.id)`);
}
