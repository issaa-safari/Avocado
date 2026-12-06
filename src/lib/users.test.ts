import { describe, expect, it } from "vitest";
import { loginEmailFor, parsePassword, parseUserInput } from "./users";

const bases = ["mombasa", "nairobi", "naivasha"];
const fd = (o: Record<string, string>) => {
  const f = new FormData();
  Object.entries(o).forEach(([k, v]) => f.set(k, v));
  return f;
};

describe("parseUserInput", () => {
  it("accepts a clerk with a phone number", () => {
    const r = parseUserInput(fd({ full_name: " Wyclife  Otieno ", phone: "0712 345 678", role: "clerk", base_id: "mombasa" }), bases);
    expect(r).toEqual({
      ok: true,
      value: { full_name: "Wyclife Otieno", phone: "254712345678", email: null, role: "clerk", base_id: "mombasa" },
    });
  });
  it("requires a base for dispatchers and clerks", () => {
    const r = parseUserInput(fd({ full_name: "Caleb K", phone: "0712345678", role: "dispatcher" }), bases);
    expect(r.ok).toBe(false);
  });
  it("lets an admin have no base and log in by email", () => {
    const r = parseUserInput(fd({ full_name: "Issa", email: "Issa@AutoTrucks.co.ke", role: "admin" }), bases);
    expect(r.ok && r.value.email).toBe("issa@autotrucks.co.ke");
  });
  it("needs a phone or email", () => {
    expect(parseUserInput(fd({ full_name: "No Login", role: "manager" }), bases).ok).toBe(false);
  });
  it("rejects bad phone numbers and unknown bases", () => {
    expect(parseUserInput(fd({ full_name: "A B", phone: "12", role: "admin" }), bases).ok).toBe(false);
    expect(parseUserInput(fd({ full_name: "A B", phone: "0712345678", role: "clerk", base_id: "kisumu" }), bases).ok).toBe(false);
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
