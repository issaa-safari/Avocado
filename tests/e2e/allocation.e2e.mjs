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
    await form.getByLabel("Start from").selectOption("dispatcher");
    await form.locator("[name=base][value=mombasa]").check();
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

  await step("save → the allocation is locked: a read-only summary with who saved it", async () => {
    await page.getByRole("button", { name: "Save allocation" }).click();
    await page.getByText("Saved ✓ 1 job, 2 trucks").waitFor();
    await page.getByText(/Last saved .* by E2E Majohn/).waitFor();
    await page.getByRole("listitem", { name: "KDX563S" }).getByText("ZJ3202 – Peter Otieno").waitFor();
    assert.equal(await page.getByRole("button", { name: "Save allocation" }).count(), 0);
    await shot("alloc-02-saved");
  });

  await step("edit: picking a truck already on job 1 asks 'Change of plan? … Move it?' (no reason needed for a move)", async () => {
    await page.getByRole("button", { name: /Edit the allocation/ }).click();
    await page.getByRole("button", { name: "+ Add new job" }).click();
    const job2 = page.getByRole("region", { name: "Job 2" });
    await choose(job2, "Job type", "contain", "Container Shunting");
    await choose(job2, "Client", "msc", "MSC");
    await choose(job2, "To", "berth 11", "BERTH 11");
    await choose(job2, "Truck", "kdx563", "KDX563S");
    const prompt = job2.getByRole("alert");
    assert.equal(
      await prompt.locator("p").innerText(),
      "Change of plan? KDX563S is already on HANANN INVESTMENT COMPANY LTD → NAIVASHA ICD. Move it?",
    );
    await shot("alloc-03-change-of-plan");
    await prompt.getByRole("button", { name: "Yes, move it here" }).click();
    assert.equal(await job2.getByLabel("Driver", { exact: true }).inputValue(), "Peter Otieno"); // driver moved with it
    assert.equal(await job1.getByLabel("Truck", { exact: true }).count(), 1); // job 1 keeps only KDX572R
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.getByText("Saved ✓ 2 jobs, 2 trucks · 1 change of plan recorded").waitFor();
  });

  await step("other base: a truck on Nairobi's list is refused by the server until the move is confirmed", async () => {
    await page.getByRole("button", { name: /Edit the allocation/ }).click();
    const job2 = page.getByRole("region", { name: "Job 2" });
    await job2.getByRole("button", { name: "+ Add truck to this job" }).click();
    const truck = job2.getByLabel("Truck", { exact: true }).nth(1);
    await truck.click();
    await truck.fill("kdx566");
    const opt = job2.getByRole("option", { name: /^KDX566S/ });
    assert.match(await opt.innerText(), /On Nairobi: NFT → MAVUNO/);
    await opt.click();
    await job2.getByText("No driver or trailer yet. You can still save and add them later.").waitFor();
    await page.getByRole("button", { name: "Save changes" }).click();
    const alert = job2.getByRole("alert").filter({ hasText: "Change of plan?" });
    await alert.waitFor();
    assert.equal(await alert.locator("p").innerText(), "Change of plan? KDX566S is already on NFT → MAVUNO (Nairobi). Move it?");
    await shot("alloc-04-other-base");
    await alert.getByRole("button", { name: "Yes, move it here" }).click();
    await page.getByText("Saved ✓ 2 jobs, 3 trucks · 1 change of plan recorded").waitFor();
  });

  await step("Change a truck: asks why, then shows it in the job's change log", async () => {
    const line = page.getByRole("listitem", { name: "KDX572R" });
    await line.getByRole("button", { name: "Change" }).click();
    const dialog = page.getByRole("dialog", { name: "Change KDX572R" });
    await choose(dialog, "Truck", "kdv655", "KDV655V");
    await dialog.getByText("KDX572R replaced by KDV655V").waitFor();
    await dialog.getByRole("button", { name: "Save change" }).click();
    await dialog.getByText("Choose a reason.").waitFor();
    await dialog.getByText("Breakdown", { exact: true }).click();
    await dialog.getByPlaceholder("Note (optional)").fill("gearbox");
    await shot("alloc-05-change");
    await dialog.getByRole("button", { name: "Save change" }).click();
    await page.getByText("Saved ✓ KDX572R replaced by KDV655V").waitFor();
    await page.getByRole("region", { name: "Job 1" }).getByText(/^Changes \(\d\)$/).click();
    await page.getByText(/KDX572R replaced by KDV655V · Breakdown – gearbox · E2E Majohn/).waitFor();
  });

  await step("one tap moves a job to its next status", async () => {
    const job1v = page.getByRole("region", { name: "Job 1" });
    await job1v.getByRole("button", { name: "→ Loading" }).click();
    await job1v.getByText("Loading", { exact: true }).first().waitFor();
    await job1v.getByRole("button", { name: /→ On Way/i }).waitFor();
  });

  await step("after the PDF is shared, a change offers a WhatsApp update with only the changes", async () => {
    await page.getByRole("button", { name: "Make PDF report" }).click();
    await page.getByText(/Mombasa allocation .* is ready/).waitFor();
    const line = page.getByRole("listitem", { name: "KDX566S" });
    await line.getByRole("button", { name: "Take off" }).click();
    const dialog = page.getByRole("dialog", { name: "Take KDX566S off the job" });
    await dialog.getByText("Client changed plan", { exact: true }).click();
    await dialog.getByRole("button", { name: "Take it off" }).click();
    const banner = page.getByRole("region", { name: "Changed after sharing" });
    await banner.waitFor();
    const text = await banner.locator("pre").innerText();
    assert.ok(text.startsWith("*UPDATE – MOMBASA ALLOCATION*"), text);
    assert.ok(text.includes("*2. MSC*\n• KDX566S taken off the job (Client changed plan)"), text);
    const wa = await banner.getByRole("link", { name: "Send update on WhatsApp" }).getAttribute("href");
    assert.equal(wa, `https://wa.me/?text=${encodeURIComponent(text)}`);
    await shot("alloc-06-update");
  });

  await step("edit mode: changing a driver asks 'Why the change?' before saving", async () => {
    await page.getByRole("button", { name: /Edit the allocation/ }).click();
    const job2 = page.getByRole("region", { name: "Job 2" });
    await choose(job2.locator("li").first(), "Driver", "john", "John Kamau");
    await page.getByRole("button", { name: "Save changes" }).click();
    const dialog = page.getByRole("dialog", { name: "Why the change?" });
    await dialog.getByText("KDX563S: driver Peter Otieno → John Kamau").waitFor();
    await shot("alloc-06b-why");
    await dialog.getByRole("button", { name: "Save with these reasons" }).click(); // "Driver absent" is suggested
    await page.getByText(/^Saved ✓/).waitFor();
    await job2.getByText(/^Changes/).click();
    await page.getByText(/driver Peter Otieno → John Kamau · Driver absent/).waitFor();
  });

  await step("a driver already on another truck today is refused (rule 3)", async () => {
    await page.getByRole("button", { name: /Edit the allocation/ }).click();
    const job2 = page.getByRole("region", { name: "Job 2" });
    await job2.getByRole("button", { name: "+ Add truck to this job" }).click();
    await choose(job2.locator("li").nth(1), "Truck", "kdx566", "KDX566S");
    await choose(job2.locator("li").nth(1), "Driver", "john", "John Kamau");
    await page.getByRole("button", { name: "Save changes" }).click();
    await job2.getByText(/John Kamau is on two trucks in this allocation/).waitFor();
  });

  await step("unsaved changes survive a reload (draft on the phone)", async () => {
    page.once("dialog", (d) => d.accept());
    await page.reload();
    await page.getByRole("button", { name: "Continue editing" }).click();
    await page.getByText(/You have unsaved changes from/).waitFor();
    await page.getByRole("button", { name: "Restore them" }).click();
    const job2 = page.getByRole("region", { name: "Job 2" });
    assert.equal(await job2.locator("li").nth(1).getByLabel("Driver", { exact: true }).inputValue(), "John Kamau");
    await shot("alloc-07-draft");
  });

  await step("Cancel changes goes back to the saved allocation", async () => {
    await page.getByRole("button", { name: "Cancel changes" }).click();
    await page.getByRole("button", { name: /Edit the allocation/ }).waitFor();
    assert.equal(await page.getByRole("listitem", { name: "KDX566S" }).count(), 0);
  });

  await step("one truck's own status: KDX563S Arrived while the rest of its job stays", async () => {
    await page.getByLabel("Status of KDX563S").selectOption({ label: "Arrived" });
    const li = page.getByRole("listitem", { name: "KDX563S" });
    await li.locator("span", { hasText: /^Arrived$/ }).waitFor();
    assert.equal(await page.getByLabel("Status of KDX563S").inputValue() !== "", true);
    const job = page.getByRole("region").filter({ has: li });
    await job.getByText(/^Changes/).click();
    await job.getByText(/KDX563S: .+ → Arrived/).waitFor();
    // the other trucks still follow the job
    const otherSelects = page.locator("select[id$='-tstatus']");
    const values = await otherSelects.evaluateAll((els) => els.map((e) => e.value));
    assert.equal(values.filter((v) => v !== "").length, 1);
    await shot("alloc-07b-truck-status");
  });

  await step("a new allocation for the 2nd shift starts empty; its shift report lists only its trucks", async () => {
    const slots = page.getByRole("group", { name: "Allocation for" });
    await slots.getByRole("button", { name: /^Whole day/ }).getByText("✓").waitFor();
    await slots.getByRole("button", { name: /^2nd/ }).click();
    await page.waitForURL(/slot=2nd/);
    const job1 = page.getByRole("region", { name: "Job 1" });
    assert.equal(await job1.getByLabel("Truck", { exact: true }).inputValue(), ""); // starts empty
    await choose(job1, "Job type", "contain", "Container Shunting");
    await choose(job1, "Client", "msc", "MSC");
    await choose(job1, "Truck", "kdx563", "KDX563S"); // also on the whole day's list: fine, another shift
    await page.getByRole("button", { name: "Save allocation" }).click();
    await page.getByText("Saved ✓ 1 job, 1 truck").waitFor();
    await slots.getByRole("button", { name: /^2nd/ }).getByText("✓").waitFor();
    await page.getByText("Mombasa · 2nd shift").first().waitFor();
    await shot("alloc-08-2nd-shift");

    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Nairobi" }).format(new Date());
    await page.goto(`${BASE}/shift?date=${today}&shift=2nd`);
    await page.getByText("Trucks from the 2nd shift allocation", { exact: true }).waitFor();
    assert.match(await page.locator("main").innerText(), /0 of 1\s+allocated trucks reported/);
    // the 1st shift has no allocation of its own: it works to the whole day's (shunting trucks only)
    await page.goto(`${BASE}/shift?date=${today}&shift=1st`);
    await page.getByText("Trucks from the Whole day allocation (no 1st shift allocation)").waitFor();
    await shot("alloc-09-shift-works-to");
  });

  await step("the 3rd shift copies the 2nd shift allocation, statuses and all, in one tap", async () => {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Nairobi" }).format(new Date());
    await page.goto(`${BASE}/allocation?date=${today}&slot=3rd`);
    await page.getByText("Start from the 2nd shift allocation and change only what is different.").waitFor();
    await page.getByRole("button", { name: "Copy the 2nd shift allocation (1 job, 1 truck)" }).click();
    const job1 = page.getByRole("region", { name: "Job 1" });
    assert.equal(await job1.getByLabel("Truck", { exact: true }).inputValue(), "KDX563S");
    await page.getByRole("button", { name: "Save allocation" }).click();
    await page.getByText("Saved ✓ 1 job, 1 truck").waitFor();
    await page.getByRole("group", { name: "Allocation for" }).getByRole("button", { name: /^3rd/ }).getByText("✓").waitFor();
    await shot("alloc-10-copy-shift");
  });

  console.log(`\n${passed} allocation e2e checks passed`);
} catch (e) {
  await shot("alloc-failure");
  console.error(`  ✗ ${e.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
}
