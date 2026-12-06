// Validation for the admin "Users" forms. Pure functions so they can be unit-tested.
import { normalizePhone, phoneLoginEmail } from "@/lib/phone";
import type { Role } from "@/lib/auth";

export const ROLES: Role[] = ["admin", "manager", "dispatcher", "clerk"];
export const MIN_PASSWORD = 8;

export type UserInput = {
  full_name: string;
  phone: string | null;
  email: string | null; // real email, optional
  role: Role;
  base_id: string | null;
};

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function parseUserInput(form: FormData, bases: string[]): Parsed<UserInput> {
  const full_name = String(form.get("full_name") ?? "").trim().replace(/\s+/g, " ");
  const phoneRaw = String(form.get("phone") ?? "").trim();
  const emailRaw = String(form.get("email") ?? "").trim().toLowerCase();
  const role = String(form.get("role") ?? "") as Role;
  const baseRaw = String(form.get("base_id") ?? "").trim();

  if (full_name.length < 2) return { ok: false, error: "Enter the person's full name." };
  if (!ROLES.includes(role)) return { ok: false, error: "Choose a role." };

  let phone: string | null = null;
  if (phoneRaw) {
    phone = normalizePhone(phoneRaw);
    if (!phone) return { ok: false, error: "Phone number doesn't look right. Example: 0712 345 678" };
  }
  const email = emailRaw || null;
  if (email && !EMAIL_RE.test(email)) return { ok: false, error: "Email doesn't look right." };
  if (!phone && !email) return { ok: false, error: "Enter a phone number or an email — it is what they log in with." };

  const base_id = baseRaw || null;
  if (base_id && !bases.includes(base_id)) return { ok: false, error: "Unknown base." };
  if ((role === "dispatcher" || role === "clerk") && !base_id)
    return { ok: false, error: "Dispatchers and clerks must belong to a base." };

  return { ok: true, value: { full_name, phone, email, role, base_id } };
}

export function parsePassword(form: FormData, field = "password"): Parsed<string> {
  const pw = String(form.get(field) ?? "");
  if (pw.length < MIN_PASSWORD) return { ok: false, error: `Password must be at least ${MIN_PASSWORD} characters.` };
  return { ok: true, value: pw };
}

/** The address Supabase Auth uses for this login: the real email if given, else an internal phone address. */
export function loginEmailFor(u: Pick<UserInput, "email" | "phone">): string {
  if (u.email) return u.email;
  if (u.phone) return phoneLoginEmail(u.phone);
  throw new Error("phone or email required");
}
