// End-to-end smoke test of login + user admin in a real browser.
// LOCAL ONLY: it creates a test clerk. Needs the app running (npm run preview or npm run dev)
// against a local Supabase (npx supabase start) and an admin made with `npm run create-admin`.
//
//   BASE_URL=http://localhost:8787 E2E_ADMIN_EMAIL=admin@example.com E2E_ADMIN_PASSWORD=... npm run test:e2e
import { createRequire } from "node:module";
// Uses an installed Playwright (project or global, via NODE_PATH=$(npm root -g)).
const { chromium } = await import("playwright").catch(() => createRequire(import.meta.url)("playwright"));
import assert from "node:assert/strict";

const BASE = process.env.BASE_URL ?? "http://localhost:8787";
const ADMIN = process.env.E2E_ADMIN_EMAIL;
const ADMIN_PW = process.env.E2E_ADMIN_PASSWORD;
const SHOTS = process.env.E2E_SCREENSHOTS; // folder for screenshots (optional)
if (!ADMIN || !ADMIN_PW) throw new Error("Set E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD");

const phoneLocal = "07" + String(Math.floor(10000000 + Math.random() * 89999999));
const clerkPw = "clerk-pass-" + Math.random().toString(36).slice(2, 8);
const results = [];
const step = async (name, fn) => {
  await fn();
  results.push(name);
  console.log(`  ✓ ${name}`);
};

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 }); // phone-sized
const page = await ctx.newPage();
const shot = async (n) => SHOTS && page.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true });

try {
  await step("logged-out user is sent to /login", async () => {
    await page.goto(`${BASE}/admin/users`);
    assert.match(page.url(), /\/login\?next=%2Fadmin%2Fusers/);
    await shot("01-login");
  });

  await step("wrong password is refused", async () => {
    await page.fill("#identifier", ADMIN);
    await page.fill("#password", "wrong-password");
    await page.click("button[type=submit]");
    await page.locator("p[role=alert]").waitFor();
    assert.match(await page.locator("p[role=alert]").innerText(), /Wrong phone number/);
  });

  await step("admin logs in by email and lands on the page they asked for", async () => {
    await page.fill("#password", ADMIN_PW);
    await page.click("button[type=submit]");
    await page.waitForURL(`${BASE}/admin/users`);
    await page.getByRole("heading", { name: "Users", exact: true }).waitFor();
  });

  await step("admin adds a Mombasa clerk with a phone login", async () => {
    const form = page.locator("section.card form").first();
    await form.locator("[name=full_name]").fill("E2E Test Clerk");
    await form.locator("[name=phone]").fill(phoneLocal);
    await form.getByLabel("Start from").selectOption("clerk");
    await form.locator("[name=base][value=mombasa]").check();
    await form.locator("[name=password]").fill(clerkPw);
    await form.locator("button").click();
    await page.getByText("E2E Test Clerk added").waitFor();
    await shot("02-users");
  });

  await step("admin logs out", async () => {
    await page.getByRole("button", { name: "Log out" }).click();
    await page.waitForURL(/\/login/);
  });

  await step("clerk logs in with the phone number typed differently (+254 …)", async () => {
    await page.fill("#identifier", "+254 " + phoneLocal.slice(1, 4) + " " + phoneLocal.slice(4));
    await page.fill("#password", clerkPw);
    await page.click("button[type=submit]");
    await page.waitForURL(`${BASE}/`);
    await page.getByText("Hello, E2E").waitFor();
    assert.ok(await page.getByText("Shift clerk · Mombasa").count());
    assert.equal(await page.getByText("Users", { exact: true }).count(), 0, "clerk must not see the Users tile");
    await shot("03-clerk-home");
  });

  await step("clerk cannot open the admin page", async () => {
    await page.goto(`${BASE}/admin/users`);
    await page.waitForURL(/\/\?denied=1/);
    await page.getByText("You don't have access to that page.").waitFor();
  });

  const viewerEmail = `viewer-${Math.random().toString(36).slice(2, 8)}@example.com`;
  await step("admin gives someone their own permissions: view allocations at two bases", async () => {
    await page.getByRole("button", { name: "Log out" }).click();
    await page.waitForURL(/\/login/);
    await page.goto(`${BASE}/login?next=%2Fadmin%2Fusers`);
    await page.fill("#identifier", ADMIN);
    await page.fill("#password", ADMIN_PW);
    await page.click("button[type=submit]");
    await page.waitForURL(`${BASE}/admin/users`);
    const form = page.locator("section.card form").first();
    await form.locator("[name=full_name]").fill("E2E Viewer");
    await form.locator("[name=email]").fill(viewerEmail);
    for (const p of ["shift.enter", "shift.close", "reports"]) await form.locator(`[name=perm][value="${p}"]`).uncheck();
    await form.locator('[name=perm][value="allocation.view"]').check();
    assert.equal(await form.getByLabel("Start from").inputValue(), "", "no preset matches: Custom");
    await form.locator("[name=base][value=mombasa]").check();
    await form.locator("[name=base][value=nairobi]").check();
    await form.locator("[name=password]").fill(clerkPw);
    await form.locator("button").click();
    await page.getByText("E2E Viewer added").waitFor();
    await page.getByText("1 permission · Mombasa, Nairobi").first().waitFor();
    await shot("04-custom-user");
    await page.getByRole("button", { name: "Log out" }).click();
    await page.waitForURL(/\/login/);
  });

  await step("the viewer sees only allocations, for their two bases, without changing them", async () => {
    await page.fill("#identifier", viewerEmail);
    await page.fill("#password", clerkPw);
    await page.click("button[type=submit]");
    await page.waitForURL(`${BASE}/`);
    await page.getByText("Custom access · Mombasa, Nairobi").waitFor();
    assert.equal(await page.getByRole("link", { name: /Shift report/ }).count(), 0);
    assert.equal(await page.getByRole("link", { name: /Reports/ }).count(), 0);
    await page.getByRole("link", { name: /Allocation/ }).click();
    await page.waitForURL(/\/allocation/);
    const opts = await page.locator("#alloc-base option").allInnerTexts();
    assert.deepEqual(opts, ["Mombasa", "Nairobi"]);
    assert.equal(await page.getByRole("button", { name: /Edit the allocation|Save allocation/ }).count(), 0);
    await shot("05-viewer-allocation");
    await page.goto(`${BASE}/shift`);
    await page.waitForURL(/\/\?denied=1/);
  });

  await step("web app manifest and service worker are served", async () => {
    const m = await (await page.request.get(`${BASE}/manifest.webmanifest`)).json();
    assert.equal(m.display, "standalone");
    assert.equal((await page.request.get(`${BASE}/sw.js`)).status(), 200);
  });

  console.log(`\n${results.length} e2e checks passed`);
} catch (e) {
  await shot("failure");
  console.error(`  ✗ ${e.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
}
