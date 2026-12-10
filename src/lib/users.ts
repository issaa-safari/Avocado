// Validation for the admin "Users" forms. Pure functions so they can be unit-tested.
import { normalizePhone, phoneLoginEmail } from "@/lib/phone";
import { PERMISSIONS, isPermission, matchingPreset, type Permission, type Preset } from "@/lib/permissions";

export const MIN_PASSWORD = 8;

export type UserInput = {
  full_name: string;
  phone: string | null;
  email: string | null; // real email, optional
  /** what they may do (the tick boxes) */
  permissions: Permission[];
  /** the bases they work on; empty when all_bases */
  bases: string[];
  all_bases: boolean;
  /** the preset these permissions match (null = custom); kept for reference only */
  role: Preset | null;
  /** home base: the first ticked base */
  base_id: string | null;
};

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Form fields: full_name, phone, email, perm (one per ticked box), base (one per ticked base), all_bases. */
export function parseUserInput(form: FormData, bases: string[]): Parsed<UserInput> {
  const full_name = String(form.get("full_name") ?? "").trim().replace(/\s+/g, " ");
  const phoneRaw = String(form.get("phone") ?? "").trim();
  const emailRaw = String(form.get("email") ?? "").trim().toLowerCase();
  const perms = form.getAll("perm").map(String);
  const ticked = form.getAll("base").map(String);
  const all_bases = form.get("all_bases") === "on";

  if (full_name.length < 2) return { ok: false, error: "Enter the person's full name." };

  let phone: string | null = null;
  if (phoneRaw) {
    phone = normalizePhone(phoneRaw);
    if (!phone) return { ok: false, error: "Phone number doesn't look right. Example: 0712 345 678" };
  }
  const email = emailRaw || null;
  if (email && !EMAIL_RE.test(email)) return { ok: false, error: "Email doesn't look right." };
  if (!phone && !email) return { ok: false, error: "Enter a phone number or an email — it is what they log in with." };

  if (perms.some((p) => !isPermission(p))) return { ok: false, error: "Unknown permission." };
  // in the order of the list, no repeats
  const permissions = PERMISSIONS.filter((p) => perms.includes(p));
  if (!permissions.some((p) => p !== "any_date")) return { ok: false, error: "Tick at least one permission." };

  if (ticked.some((b) => !bases.includes(b))) return { ok: false, error: "Unknown base." };
  const mine = all_bases ? [] : bases.filter((b) => ticked.includes(b));
  if (!all_bases && !mine.length) return { ok: false, error: "Tick the bases this person works on, or All bases." };

  return {
    ok: true,
    value: {
      full_name,
      phone,
      email,
      permissions,
      bases: mine,
      all_bases,
      role: matchingPreset(permissions, all_bases),
      base_id: mine[0] ?? null,
    },
  };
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
