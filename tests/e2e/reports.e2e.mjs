// End-to-end: PDF report + WhatsApp share from a phone-sized screen.
// LOCAL ONLY. Load tests/e2e/fixtures.sql then tests/e2e/shift-fixtures.sql (today's Mombasa allocation).
//
//   BASE_URL=http://localhost:8787 E2E_ADMIN_EMAIL=... E2E_ADMIN_PASSWORD=... E2E_DB_URL=postgres://... npm run test:e2e:reports
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const { chromium } = await import("playwright").catch(() => createRequire(import.meta.url)("playwright"));

const BASE = process.env.BASE_URL ?? "http://localhost:8787";
const ADMIN = process.env.E2E_ADMIN_EMAIL;
const ADMIN_PW = process.env.E2E_ADMIN_PASSWORD;
const DB = process.env.E2E_DB_URL;
const SHOTS = process.env.E2E_SCREENSHOTS;
if (!ADMIN || !ADMIN_PW || !DB) throw new Error("Set E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD and E2E_DB_URL");

const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const phone = "07" + String(Math.floor(10000000 + Math.random() * 89999999));
const pw = "disp-pass-" + Math.random().toString(36).slice(2, 8);
let passed = 0;
const step = async (name, fn) => {
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
};
const sql = (q) => execFileSync("psql", [DB, "-Atc", q], { encoding: "utf8" }).trim();

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: SHOTS ? 2 : 1 });
// Headless Chrome has no share sheet: record what would be shared.
await ctx.addInitScript(() => {
  navigator.canShare = (d) => !!d?.files?.length;
  navigator.share = async (d) => {
    window.__shared = { text: d.text, title: d.title, files: d.files.map((f) => ({ name: f.name, type: f.type, size: f.size })) };
  };
});
const page = await ctx.newPage();
const shot = (n) => SHOTS && page.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true });
const panel = () => page.getByRole("region", { name: "Report and share" });

async function login(id, password) {
  await page.goto(`${BASE}/login`);
  if (id.includes("@")) await page.getByRole("button", { name: "Log in with email instead" }).click();
  await page.fill("#identifier", id);
  await page.fill("#password", password);
  await page.click("button[type=submit]");
  await page.waitForURL(`${BASE}/`);
}

let allocLink;
try {
  await step("admin adds a Mombasa dispatcher", async () => {
    await login(ADMIN, ADMIN_PW);
    await page.goto(`${BASE}/admin/users`);
    const form = page.locator("section.card form").first();
    await form.locator("[name=full_name]").fill("E2E Reports");
    await form.locator("[name=phone]").fill(phone);
    await form.locator("[name=role]").selectOption("dispatcher");
    await form.locator("[name=base_id]").selectOption("mombasa");
    await form.locator("[name=password]").fill(pw);
    await form.locator("button").click();
    await page.getByText("E2E Reports added").waitFor();
    await page.getByRole("button", { name: "Log out" }).click();
    await page.waitForURL(/login/);
    await login(phone, pw);
  });

  await step("allocation: the saved allocation has the report panel; the PDF is made on the server", async () => {
    await page.goto(`${BASE}/allocation`);
    await page.getByText(/^Saved ✓/).waitFor();
    await panel().getByRole("button", { name: "Make PDF report" }).click();
    await panel().getByText(/Mombasa allocation .* is ready/).waitFor();
    await panel().getByRole("button", { name: "Share PDF (WhatsApp…)" }).waitFor();
    allocLink = await panel().getByRole("link", { name: "Open PDF" }).getAttribute("href");
    assert.match(allocLink, /\/r\/[0-9a-f-]{36}$/);
  });

  await step("WhatsApp message: our usual style, with the PDF link", async () => {
    await panel().getByText("Message preview").click();
    const text = await panel().locator("pre").innerText();
    assert.ok(text.startsWith("*AUTO TRUCKS – MOMBASA ALLOCATION*"), text);
    assert.ok(text.includes("*1. MSC*"), text);
    assert.ok(text.includes("• KDX563S / ZJ3202 – Peter Otieno"), text);
    assert.ok(text.includes("*2. MAISHA MINERAL FERTILIZER*"), text);
    assert.ok(text.includes("*Total: 2 jobs · 3 trucks*"), text);
    assert.ok(text.endsWith(`PDF: ${allocLink}`), text);
    const wa = await panel().getByRole("link", { name: "Send as WhatsApp message" }).getAttribute("href");
    assert.equal(wa, `https://wa.me/?text=${encodeURIComponent(text)}`);
    await shot("report-01-panel");
  });

  await step("Share PDF hands the PDF file itself to the phone's share sheet", async () => {
    await panel().getByRole("button", { name: "Share PDF (WhatsApp…)" }).click();
    const shared = await page.evaluate(() => window.__shared);
    assert.equal(shared.files.length, 1);
    assert.equal(shared.files[0].type, "application/pdf");
    assert.match(shared.files[0].name, /^AutoTrucks-Mombasa-allocation-\d{4}-\d{2}-\d{2}\.pdf$/);
    assert.ok(shared.files[0].size > 1000);
    assert.ok(shared.text.includes(allocLink));
  });

  await step("the link opens the PDF without logging in", async () => {
    const anon = await browser.newContext();
    const res = await anon.request.get(allocLink);
    assert.equal(res.status(), 200);
    assert.equal(res.headers()["content-type"], "application/pdf");
    const body = await res.body();
    assert.equal(body.subarray(0, 5).toString(), "%PDF-");
    if (SHOTS) writeFileSync(`${SHOTS}/allocation.pdf`, body);
    const missing = await anon.request.get(`${BASE}/r/00000000-0000-4000-8000-000000000000`);
    assert.equal(missing.status(), 404);
    await anon.close();
  });

  await step("the link stops working after 7 days", async () => {
    const id = allocLink.split("/").pop();
    sql(`update public.reports set created_at = now() - interval '8 days' where id = '${id}'`);
    const res = await page.request.get(allocLink);
    assert.equal(res.status(), 410);
    assert.match(await res.text(), /This link has expired/);
  });

  await step("shift report: closed, then PDF and message with trips and NIL reasons", async () => {
    await page.goto(`${BASE}/shift?date=${today}&shift=1st`);
    const c = page.getByRole("region", { name: "KDX563S", exact: true });
    await c.getByRole("button", { expanded: false }).click();
    await c.getByLabel("Containers (= trips)").fill("2");
    await c.getByLabel("DN / gate pass").fill("7403");
    await c.getByRole("button", { name: "Save KDX563S" }).click();
    await page.getByRole("status").getByText("KDX563S saved ✓ 2 trips · 2 containers").waitFor();
    for (const [plate, why, note] of [
      ["KDX572R", "Breakdown", "gearbox"],
      ["KDA300F", "Waiting at port", ""],
    ]) {
      const t = page.getByRole("region", { name: plate, exact: true });
      await t.getByRole("button", { expanded: false }).click();
      await t.getByRole("button", { name: "NIL – didn't work" }).click();
      await t.getByRole("radio", { name: why }).check({ force: true });
      if (note) await t.getByLabel("Remarks (optional)").fill(note);
      await t.getByRole("button", { name: `Save ${plate}` }).click();
      await page.getByRole("status").getByText(`${plate} saved ✓ NIL`).waitFor();
    }
    assert.equal(await panel().getByRole("button", { name: "Make PDF report" }).count(), 0, "PDF only after closing");
    await page.getByRole("button", { name: "Close the 1st shift" }).click();
    await page.getByRole("status", { name: "Shift closed" }).waitFor();
    await panel().getByRole("button", { name: "Make PDF report" }).click();
    await panel().getByText(/Mombasa 1st shift report .* is ready/).waitFor();
    await panel().getByText("Message preview").click();
    const text = await panel().locator("pre").innerText();
    for (const want of [
      "*AUTO TRUCKS – MOMBASA SHIFT REPORT*",
      "*MSC · MSC ANNA* (PORT → BERTH 11)",
      "• KDX563S – 2 trips · 2 containers (GP 7403)",
      "• KDX572R – NIL _Breakdown – gearbox_",
      "• KDA300F – NIL _Waiting at port_",
      "*Total: 2 trips* · 2 containers",
      "Reported 3 of 3 allocated trucks",
    ])
      assert.ok(text.includes(want), `missing "${want}" in:\n${text}`);
    const link = await panel().getByRole("link", { name: "Open PDF" }).getAttribute("href");
    const res = await page.request.get(link);
    assert.equal(res.headers()["content-type"], "application/pdf");
    if (SHOTS) writeFileSync(`${SHOTS}/shift.pdf`, await res.body());
    await shot("report-02-shift");
  });

  await step("Reports page lists recent reports", async () => {
    await page.goto(`${BASE}/`);
    await page.getByRole("link", { name: /Reports/ }).click();
    await page.waitForURL(/\/reports/);
    await page.getByRole("link", { name: /Mombasa 1st shift/ }).first().waitFor();
    await shot("report-03-page");
  });

  console.log(`\n${passed} report e2e checks passed`);
} catch (e) {
  await shot("report-failure");
  console.error(`  ✗ ${e.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
}
