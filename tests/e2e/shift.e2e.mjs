// End-to-end: a shift clerk reports trips on a phone-sized screen.
// LOCAL ONLY: creates a clerk and saves trip lines. Load tests/e2e/fixtures.sql then tests/e2e/shift-fixtures.sql.
//
//   BASE_URL=http://localhost:8787 E2E_ADMIN_EMAIL=... E2E_ADMIN_PASSWORD=... npm run test:e2e:shift
import { createRequire } from "node:module";
import assert from "node:assert/strict";
const { chromium } = await import("playwright").catch(() => createRequire(import.meta.url)("playwright"));

const BASE = process.env.BASE_URL ?? "http://localhost:8787";
const ADMIN = process.env.E2E_ADMIN_EMAIL;
const ADMIN_PW = process.env.E2E_ADMIN_PASSWORD;
const SHOTS = process.env.E2E_SCREENSHOTS;
if (!ADMIN || !ADMIN_PW) throw new Error("Set E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD");

const nairobi = (offset = 0) => {
  const d = new Date(Date.now() + 3 * 3600_000 + offset * 86400_000);
  return d.toISOString().slice(0, 10);
};
const today = nairobi(0);
const yesterday = nairobi(-1);
const lastWeek = nairobi(-7);
const ddmm = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

const phone = "07" + String(Math.floor(10000000 + Math.random() * 89999999));
const pw = "clerk-pass-" + Math.random().toString(36).slice(2, 8);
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
const card = (plate) => page.getByRole("region", { name: plate, exact: true });
const flash = () => page.getByRole("status");

async function login(id, password) {
  await page.goto(`${BASE}/login`);
  if (id.includes("@")) await page.getByRole("button", { name: "Log in with email instead" }).click();
  await page.fill("#identifier", id);
  await page.fill("#password", password);
  await page.click("button[type=submit]");
  await page.waitForURL(`${BASE}/`);
}

try {
  await step("admin adds a Mombasa shift clerk", async () => {
    await login(ADMIN, ADMIN_PW);
    await page.goto(`${BASE}/admin/users`);
    const form = page.locator("section.card form").first();
    await form.locator("[name=full_name]").fill("E2E Wyclife");
    await form.locator("[name=phone]").fill(phone);
    await form.getByLabel("Start from").selectOption("clerk");
    await form.locator("[name=base][value=mombasa]").check();
    await form.locator("[name=password]").fill(pw);
    await form.locator("button").click();
    await page.getByText("E2E Wyclife added").waitFor();
    await page.getByRole("button", { name: "Log out" }).click();
    await page.waitForURL(/login/);
  });

  await step("clerk opens Shift report; today's allocated trucks are listed (rule 9)", async () => {
    await login(phone, pw);
    assert.equal(await page.getByRole("link", { name: /Allocation/ }).count(), 0, "clerks don't allocate");
    await page.getByRole("link", { name: /Shift report/ }).click();
    await page.waitForURL(/\/shift/);
    await page.goto(`${BASE}/shift?date=${today}&shift=1st`);
    await card("KDX563S").getByText("Peter Otieno · ZJ3202").waitFor();
    await card("KDX563S").getByText("MSC · MSC ANNA").waitFor();
    await card("KDX563S").getByText("PORT → BERTH 11").waitFor();
    await page.getByText("0 of 3 allocated trucks reported").waitFor();
    await shot("shift-01-list");
  });

  await step("a gate pass used last week is refused and says where (rule 4)", async () => {
    await card("KDX563S").getByRole("button", { expanded: false }).click();
    const c = card("KDX563S");
    assert.equal(await c.getByLabel("Counting").inputValue(), "containers");
    await c.getByLabel("Containers (= trips)").fill("2");
    await c.getByLabel("DN / gate pass").fill("7276");
    await c.getByRole("button", { name: "Save KDX563S" }).click();
    await c.getByText(`7276 was used on ${ddmm(lastWeek)} for KDV655V (1st shift).`).waitFor();
    await shot("shift-02-gate-pass");
  });

  await step("same container on the same truck since last night's 3rd shift asks first (rule 5)", async () => {
    const c = card("KDX563S");
    await c.getByLabel("DN / gate pass").fill("7401");
    await c.getByLabel("Container no.").fill("mscu 1234567");
    await c.getByRole("button", { name: "Save KDX563S" }).click();
    const alert = c.getByRole("alert");
    await alert
      .getByText(`Container MSCU1234567 was already reported for KDX563S on ${ddmm(yesterday)} (3rd shift). Count it again?`)
      .waitFor();
    await shot("shift-03-container");
    await alert.getByRole("button", { name: "Yes, count it again" }).click();
    await flash().getByText("KDX563S saved ✓ 2 trips · 2 containers").waitFor();
  });

  await step("NIL asks why the truck didn't work", async () => {
    await card("KDX572R").getByRole("button", { expanded: false }).click();
    const c = card("KDX572R");
    await c.getByRole("button", { name: "NIL – didn't work" }).click();
    await c.getByRole("button", { name: "Save KDX572R" }).click();
    await c.getByText("NIL: say why the truck didn't work.").waitFor();
    await c.getByRole("radio", { name: "Breakdown" }).check({ force: true });
    await c.getByLabel("Remarks (optional)").fill("gearbox");
    await shot("shift-03b-nil");
    await c.getByRole("button", { name: "Save KDX572R" }).click();
    await flash().getByText("KDX572R saved ✓ NIL").waitFor();
    // 0 trips is amber with its reason, never a green tick
    await card("KDX572R").getByText("NIL · Breakdown", { exact: true }).waitFor();
    if (await card("KDX572R").getByText("✓ NIL").count()) throw new Error("0 trips must not show a green tick");
  });

  await step("Close shift lists the trucks not reported yet", async () => {
    await page.getByText("2 of 3 allocated trucks reported").waitFor();
    await page.getByRole("button", { name: "Close the 1st shift" }).click();
    const alert = page.getByRole("region", { name: "Close the shift" }).getByRole("alert");
    await alert.getByText("Not reported yet:").waitFor();
    await alert.getByRole("button", { name: "KDA300F" }).waitFor();
    assert.equal(await page.getByRole("progressbar").getAttribute("aria-valuenow"), "2");
  });

  await step("fertilizer: 1280 bags = 2 loads (rule 8)", async () => {
    await card("KDA300F").getByRole("button", { expanded: false }).click();
    const c = card("KDA300F");
    assert.equal(await c.getByLabel("Counting").inputValue(), "bags");
    await c.getByLabel("Bags").fill("1280");
    assert.equal(await c.getByLabel("Loads (trips)").inputValue(), "2");
    await c.getByLabel("DN / gate pass").fill("7402");
    await c.getByRole("button", { name: "Save KDA300F" }).click();
    await flash().getByText("KDA300F saved ✓ 2 trips · 1280 bags").waitFor();
  });

  await step("another truck can be added, flagged 'not on allocation' (rule 9)", async () => {
    const input = page.getByLabel("Truck not on the allocation");
    await input.click();
    await input.fill("kdx 566");
    await page.getByRole("option", { name: /^KDX566S/ }).click();
    const c = card("KDX566S");
    await c.getByText("Not on allocation").waitFor();
    await c.getByLabel("Trips").fill("1");
    await c.getByRole("button", { name: "Save KDX566S" }).click();
    await flash().getByText("KDX566S saved ✓ 1 trip · not on allocation").waitFor();
    await page.getByText("3 of 3 allocated trucks reported").waitFor();
    await shot("shift-04-done");
  });

  await step("saved trucks show as done after a reload", async () => {
    await page.reload();
    await card("KDX563S").getByText("✓ 2 trips · 2 containers").waitFor();
    await card("KDX572R").getByText("NIL · Breakdown", { exact: true }).waitFor();
    await card("KDX566S").getByText("Not on allocation").waitFor();
  });

  await step("unsaved typing survives a reload (draft on the phone)", async () => {
    await card("KDX572R").getByRole("button", { expanded: false }).click();
    await card("KDX572R").getByLabel("Remarks").fill("puncture at berth 11");
    page.once("dialog", (d) => d.accept());
    await page.reload();
    await page.getByText(/Unsaved changes from this phone were restored/).waitFor();
    await card("KDX572R").getByText("Unsaved").waitFor();
    await card("KDX572R").getByRole("button", { expanded: false }).click();
    assert.equal(await card("KDX572R").getByLabel("Remarks").inputValue(), "puncture at berth 11");
    await shot("shift-05-draft");
  });

  await step("clerk closes the shift: locked, PDF available, no reopen for clerks", async () => {
    await card("KDX572R").getByRole("button", { name: "Cancel changes" }).click();
    await page.getByRole("button", { name: "Close the 1st shift" }).click();
    const s = page.getByRole("status", { name: "Shift closed" });
    await s.getByText(/Closed \d\d\/\d\d\/\d{4} \d\d:\d\d by E2E Wyclife/).waitFor();
    await s.getByText("Ask someone who can reopen shift reports").waitFor();
    assert.ok(await card("KDX563S").getByRole("button").first().isDisabled(), "cards are locked");
    await page.getByRole("button", { name: "Make PDF report" }).waitFor();
    assert.equal(await page.getByLabel("Truck not on the allocation").count(), 0);
    await shot("shift-06-closed");
  });

  await step("3rd shift: before 12:00 it means last night's (rule 7)", async () => {
    page.once("dialog", (d) => d.accept());
    await page.goto(`${BASE}/shift?date=${today}&shift=1st`);
    await page.getByRole("group", { name: "Shift" }).getByRole("button", { name: "3rd", exact: true }).click();
    await page.waitForURL(/shift=3rd/);
    const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Nairobi", hour: "2-digit", hourCycle: "h23" }).format(new Date()));
    const expected = hour < 12 ? yesterday : today;
    assert.ok(page.url().includes(`date=${expected}`), `expected date ${expected} in ${page.url()}`);
  });

  await step("a clerk can't open last week", async () => {
    await page.goto(`${BASE}/shift?date=${lastWeek}&shift=1st`);
    assert.notEqual(await page.getByLabel("Date").inputValue(), lastWeek);
  });

  await step("admin reopens with a reason and adds the unallocated truck to the allocation", async () => {
    await page.context().clearCookies();
    await login(ADMIN, ADMIN_PW);
    await page.goto(`${BASE}/shift?date=${today}&shift=1st&base=mombasa`);
    await page.getByRole("button", { name: "Reopen to make changes" }).click();
    const d = page.getByRole("dialog", { name: "Reopen the shift report" });
    await d.getByRole("button", { name: "Reopen" }).click();
    await d.getByText("Say why it is being reopened.").waitFor();
    await d.getByLabel("Why?").fill("KDX566S trips to check");
    await d.getByRole("button", { name: "Reopen" }).click();
    await page.getByText(/Reopened .* by .*: KDX566S trips to check/).waitFor();
    // KDX566S is on Nairobi's list today: refused, and it says where
    let c = card("KDX566S");
    await c.getByRole("button", { name: "Add to allocation" }).click();
    await c.getByText(/KDX566S is already on .*\(Nairobi\)/).waitFor();
    // a free truck that reported trips is added in one tap
    const input = page.getByLabel("Truck not on the allocation");
    await input.click();
    await input.fill("kda301");
    await page.getByRole("option", { name: /^KDA301F/ }).click();
    c = card("KDA301F");
    await c.getByLabel("Counting").selectOption("bags");
    await c.getByLabel("Bags").fill("640");
    await c.getByRole("button", { name: "Save KDA301F" }).click();
    await flash().getByText("KDA301F saved ✓ 1 trip · 640 bags · not on allocation").waitFor();
    await c.getByLabel("Add KDA301F to the allocation").selectOption({ label: "2. MAISHA MINERAL FERTILIZER" });
    await c.getByRole("button", { name: "Add to allocation" }).click();
    await flash().getByText("KDA301F added to the allocation ✓ MAISHA MINERAL FERTILIZER").waitFor();
    await card("KDA301F").getByText("Not on allocation").waitFor({ state: "detached" });
    await page.getByText("4 of 4 allocated trucks reported").waitFor();
    await shot("shift-07-reopened");
  });

  const dmy = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
  await step("a trip still on the road counts 0 and counts as reported", async () => {
    const c = card("KDX572R");
    await c.getByRole("button", { expanded: false }).click();
    await c.getByLabel("Containers (= trips)").fill("1");
    await c.getByLabel(/Still on the road/).check();
    await c.getByRole("button", { name: "Save KDX572R" }).click();
    await flash().getByText("KDX572R saved ✓ 🚚 on the road (counts when it arrives)").waitFor();
    await card("KDX572R").getByRole("list", { name: "KDX572R on the road" }).getByText("left this shift").waitFor();
    await page.getByText("4 of 4 allocated trucks reported").waitFor();
  });

  await step("the next shift shows it on the road until someone taps Arrived; then it counts there", async () => {
    await page.goto(`${BASE}/shift?date=${today}&shift=2nd&base=mombasa`);
    const c = card("KDX572R");
    await c.getByText(`since ${dmy(today)} 1st shift`).waitFor();
    await page.getByText(/^1 of \d+ allocated trucks reported/).waitFor();
    await shot("shift-08-on-road");
    await c.getByRole("button", { name: "Arrived" }).click();
    await flash().getByText("KDX572R arrived ✓ The trip now counts in the 2nd shift report.").waitFor();
    await card("KDX572R").getByText(/^✓ 1/).waitFor();
    await card("KDX572R").getByRole("button", { expanded: false }).click();
    await card("KDX572R").getByText(`🚚 Arrived this shift · left ${dmy(today)} 1st shift`).waitFor();
    await shot("shift-09-arrived");
    // the shift it left in still shows it as reported (on the road)
    await page.goto(`${BASE}/shift?date=${today}&shift=1st&base=mombasa`);
    await card("KDX572R").getByText(`arrived ${dmy(today)} 2nd shift`).waitFor();
    await page.getByText("4 of 4 allocated trucks reported").waitFor();
  });

  await step("Nairobi has one shift report for the whole day, with every allocated truck", async () => {
    await page.goto(`${BASE}/shift?date=${today}&base=nairobi`);
    const shifts = await page.getByRole("group", { name: "Shift" }).getByRole("button").allInnerTexts();
    assert.deepEqual(shifts, ["Whole day"]);
    await page.getByText(`${dmy(today)} (today) · Whole day · Nairobi`).waitFor();
    const c = card("KDX566S");
    await c.getByRole("button", { expanded: false }).click();
    await c.getByLabel("Trips", { exact: true }).fill("2");
    await c.getByRole("button", { name: "Save KDX566S" }).click();
    await flash().getByText(/^KDX566S saved ✓ 2 trips/).waitFor();
    await page.getByRole("button", { name: "Close the whole-day report" }).waitFor();
    await shot("shift-10-nairobi-whole-day");
  });

  console.log(`\n${passed} shift e2e checks passed`);
} catch (e) {
  await shot("shift-failure");
  console.error(`  ✗ ${e.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
}
