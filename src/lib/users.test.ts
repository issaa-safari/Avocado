import { describe, expect, it } from "vitest";
import { PERMISSIONS } from "./permissions";
import { loginEmailFor, parsePassword, parseUserInput } from "./users";

const bases = ["mombasa", "nairobi", "naivasha"];
const fd = (o: Record<string, string | string[]>) => {
  const f = new FormData();
  Object.entries(o).forEach(([k, v]) => (Array.isArray(v) ? v : [v]).forEach((x) => f.append(k, x)));
  return f;
};
const CLERK = ["shift.enter", "shift.close", "reports"];

describe("parseUserInput", () => {
  it("accepts a shift clerk with a phone number", () => {
    const r = parseUserInput(fd({ full_name: " Wyclife  Otieno ", phone: "0712 345 678", perm: CLERK, base: "mombasa" }), bases);
    expect(r).toEqual({
      ok: true,
      value: {
        full_name: "Wyclife Otieno",
        phone: "254712345678",
        email: null,
        permissions: ["shift.enter", "shift.close", "reports"],
        bases: ["mombasa"],
        all_bases: false,
        role: "clerk",
        base_id: "mombasa",
      },
    });
  });
  it("keeps any mix of permissions and several bases (custom)", () => {
    const r = parseUserInput(
      fd({ full_name: "Caleb K", phone: "0712345678", perm: ["allocation.view", "any_date", "reports"], base: ["naivasha", "mombasa"] }),
      bases,
    );
    expect(r.ok && r.value).toMatchObject({
      permissions: ["allocation.view", "reports", "any_date"],
      bases: ["mombasa", "naivasha"],
      role: null,
      base_id: "mombasa",
    });
  });
  it("needs bases unless All bases is ticked", () => {
    expect(parseUserInput(fd({ full_name: "Caleb K", phone: "0712345678", perm: CLERK }), bases).ok).toBe(false);
    const r = parseUserInput(fd({ full_name: "Issa", email: "Issa@AutoTrucks.co.ke", perm: CLERK, all_bases: "on", base: "mombasa" }), bases);
    expect(r.ok && r.value).toMatchObject({ email: "issa@autotrucks.co.ke", all_bases: true, bases: [], base_id: null });
  });
  it("matches the admin preset", () => {
    const r = parseUserInput(fd({ full_name: "Issa", email: "a@b.co", perm: [...PERMISSIONS], all_bases: "on" }), bases);
    expect(r.ok && r.value.role).toBe("admin");
  });
  it("needs at least one permission (Any date alone is not enough)", () => {
    expect(parseUserInput(fd({ full_name: "A B", phone: "0712345678", base: "mombasa" }), bases).ok).toBe(false);
    expect(parseUserInput(fd({ full_name: "A B", phone: "0712345678", perm: "any_date", base: "mombasa" }), bases).ok).toBe(false);
    expect(parseUserInput(fd({ full_name: "A B", phone: "0712345678", perm: "fly", base: "mombasa" }), bases).ok).toBe(false);
  });
  it("needs a phone or email", () => {
    expect(parseUserInput(fd({ full_name: "No Login", perm: CLERK, base: "mombasa" }), bases).ok).toBe(false);
  });
  it("rejects bad phone numbers and unknown bases", () => {
    expect(parseUserInput(fd({ full_name: "A B", phone: "12", perm: CLERK, base: "mombasa" }), bases).ok).toBe(false);
    expect(parseUserInput(fd({ full_name: "A B", phone: "0712345678", perm: CLERK, base: "kisumu" }), bases).ok).toBe(false);
  });
});

describe("passwords and login emails", () => {
  it("requires 8+ characters", () => {
    expect(parsePassword(fd({ password: "short" })).ok).toBe(false);
    expect(parsePassword(fd({ password: "longenough" })).ok).toBe(true);
  });
  it("uses the real email when present, else the phone address", () => {
    expect(loginEmailFor({ email: "a@b.co", phone: "254712345678" })).toBe("a@b.co");
    expect(loginEmailFor({ email: null, phone: "254712345678" })).toBe("254712345678@phone.ops.autotrucks.co.ke");
  });
});
