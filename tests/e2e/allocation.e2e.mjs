// End-to-end: a dispatcher builds today's allocation on a phone-sized screen.
// LOCAL ONLY: creates a dispatcher and saves allocations. Load tests/e2e/fixtures.sql first.
//
//   BASE_URL=http://localhost:8787 E2E_ADMIN_EMAIL=... E2E_ADMIN_PASSWORD=... npm run test:e2e:allocation
import { createRequire } from "node:module";
import assert from "node:assert/strict";
const { chromium } = await import("playwright").catch(() => createRequire(import.meta.url)("playwright"));

const BASE = process.env.BASE_URL ?? "http://localhost:8787";
const ADMIN = process.env.E2E_ADMIN_EMAIL;
const ADMIN_PW = process.env.E2E_ADMIN_PASSWORD;
const SHOTS = process.env.E2E_SCREENSHOTS;
if (!ADMIN || !ADMIN_PW) throw new Error("Set E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD");

const phone = "07" + String(Math.floor(10000000 + Math.random() * 89999999));
const pw = "disp-pass-" + Math.random().toString(36).slice(2, 8);
let passed = 0;
const step = async (name, fn) => {
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
};

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: SHOTS ? 2 : 1 });
const page = await ctx.newPage();
const shot = (n) => SHOTS && page.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true });

/** Pick from a Combobox: focus the field (by label, within scope), type, tap the option. */
async function choose(scope, label, typed, option = typed) {
  const input = scope.getByLabel(label, { exact: true });
  await input.click();
  await input.fill(typed);
  await scope.getByRole("option", { name: new RegExp(`^${option.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) }).first().click();
}

async function login(id, password) {
  await page.goto(`${BASE}/login`);
  await page.fill("#identifier", id);
  await page.fill("#password", password);
  await page.click("button[type=submit]");
  await page.waitForURL(`${BASE}/`);
}

try {
  await step("admin adds a Mombasa dispatcher", async () => {
    await login(ADMIN, ADMIN_PW);
    await page.goto(`${BASE}/admin/users`);
    const form = page.locator("section.card form").first();
    await form.locator("[name=full_name]").fill("E2E Majohn");
    await form.locator("[name=phone]").fill(phone);
    await form.locator("[name=role]").selectOption("dispatcher");
    await form.locator("[name=base_id]").selectOption("mombasa");
    await form.locator("[name=password]").fill(pw);
    await form.locator("button").click();
    await page.getByText("E2E Majohn added").waitFor();
    await page.getByRole("button", { name: "Log out" }).click();
    await page.waitForURL(/login/);
  });

  await step("dispatcher opens Allocation from the home screen", async () => {
    await login(phone, pw);
    await page.getByRole("link", { name: /Allocation/ }).click();
    await page.waitForURL(/\/allocation/);
    await page.getByRole("heading", { name: "Allocation" }).waitFor();
  });

  const job1 = page.getByRole("region", { name: "Job 1" });

  await step("job details entered once; picking a truck fills its usual trailer and driver", async () => {
    await choose(job1, "Job type", "transp", "Transport / Delivery");
    await choose(job1, "Client", "hanann", "HANANN INVESTMENT COMPANY LTD");
    await choose(job1, "From", "port", "PORT");
    await choose(job1, "To", "naiv", "NAIVASHA ICD");
    await job1.getByLabel("Vessel").fill("MSC ANNA");
    await choose(job1, "Truck", "kdx563", "KDX563S");
    assert.equal(await job1.getByLabel("Driver", { exact: true }).inputValue(), "Peter Otieno");
    assert.equal(await job1.getByLabel("Trailer", { exact: true }).inputValue(), "ZJ3202");
  });

  await step("a mistyped plate suggests the closest fleet truck (KDX672R → KDX572R?)", async () => {
    await job1.getByRole("button", { name: "+ Add truck to this job" }).click();
    const truck2 = job1.getByLabel("Truck", { exact: true }).nth(1);
    await truck2.click();
    await truck2.fill("kdx 672 r");
    await job1.getByRole("option", { name: /Add “kdx 672 r”/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText("KDX672R isn't in the fleet").waitFor();
    await shot("alloc-01-suggest");
    await dialog.getByRole("button", { name: "Use KDX572R" }).click();
    assert.equal(await truck2.inputValue(), "KDX572R");
  });

  await step("save → confirmation", async () => {
    await page.getByRole("button", { name: "Save allocation" }).click();
    await page.getByText("Saved ✓ 1 job(s), 2 truck(s)").waitFor();
    await shot("alloc-02-saved");
  });

  await step("same list: picking a truck already on job 1 asks 'Change of plan? … Move it?'", async () => {
    await page.getByRole("button", { name: "+ Add new job" }).click();
    const job2 = page.getByRole("region", { name: "Job 2" });
    await choose(job2, "Job type", "contain", "Container Shunting");
    await choose(job2, "Client", "msc", "MSC");
    await choose(job2, "To", "berth 11", "BERTH 11");
    await choose(job2, "Truck", "kdx563", "KDX563S"); // the option is hinted "On HANANN … (this list)"
    const prompt = job2.getByRole("alert");
    assert.equal(
      await prompt.locator("p").innerText(),
      "Change of plan? KDX563S is already on HANANN INVESTMENT COMPANY LTD → NAIVASHA ICD. Move it?",
    );
    await shot("alloc-03-change-of-plan");
    await prompt.getByRole("button", { name: "Yes, move it here" }).click();
    assert.equal(await job2.getByLabel("Driver", { exact: true }).inputValue(), "Peter Otieno"); // driver moved with it
    assert.equal(await job1.getByLabel("Truck", { exact: true }).count(), 1); // job 1 keeps only KDX572R
    await page.getByRole("button", { name: "Save allocation" }).click();
    await page.getByText("Saved ✓ 2 job(s), 2 truck(s) · 1 change(s) of plan recorded").waitFor();
  });

  await step("other base: a truck on Nairobi's list is refused by the server until the move is confirmed", async () => {
    const job2 = page.getByRole("region", { name: "Job 2" });
    await job2.getByRole("button", { name: "+ Add truck to this job" }).click();
    const truck = job2.getByLabel("Truck", { exact: true }).nth(1);
    await truck.click();
    await truck.fill("kdx566");
    const opt = job2.getByRole("option", { name: /^KDX566S/ });
    assert.match(await opt.innerText(), /On Nairobi: NFT → MAVUNO/);
    await opt.click();
    await page.getByRole("button", { name: "Save allocation" }).click();
    const alert = job2.getByRole("alert").filter({ hasText: "Change of plan?" });
    await alert.waitFor();
    assert.equal(
      await alert.locator("p").innerText(),
      "Change of plan? KDX566S is already on NFT → MAVUNO (Nairobi). Move it?",
    );
    await shot("alloc-04-other-base");
    await alert.getByRole("button", { name: "Yes, move it here" }).click();
    await page.getByText(/Saved ✓ 2 job\(s\), 3 truck\(s\) · 1 change\(s\) of plan recorded/).waitFor();
  });

  await step("a driver already on another truck today is refused (rule 3)", async () => {
    const job2 = page.getByRole("region", { name: "Job 2" });
    // give KDX566S the driver who is on KDX563S
    await choose(job2.locator("li").nth(1), "Driver", "peter", "Peter Otieno");
    await page.getByRole("button", { name: "Save allocation" }).click();
    await job2.getByText(/Peter Otieno is on two trucks in this allocation/).waitFor();
    await shot("alloc-05-driver");
  });

  await step("unsaved changes survive a reload (draft on the phone)", async () => {
    // the page warns "Leave site?" because of unsaved changes; leave anyway
    page.once("dialog", (d) => d.accept());
    await page.reload();
    await page.getByText(/You have unsaved changes from/).waitFor();
    await shot("alloc-06-draft");
    await page.getByRole("button", { name: "Restore them" }).click();
    const job2 = page.getByRole("region", { name: "Job 2" });
    assert.equal(await job2.locator("li").nth(1).getByLabel("Driver", { exact: true }).inputValue(), "Peter Otieno");
  });

  console.log(`\n${passed} allocation e2e checks passed`);
} catch (e) {
  await shot("alloc-failure");
  console.error(`  ✗ ${e.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
}
