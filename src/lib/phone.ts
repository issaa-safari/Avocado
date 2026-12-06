// Kenyan phone numbers as typed by staff -> 2547XXXXXXXX (digits, no +).
// Accepts 0712 345 678, +254 712 345 678, 254712345678, 712345678, 0112345678.
export function normalizePhone(input: string): string | null {
  const digits = (input ?? "").replace(/\D/g, "");
  let n: string;
  if (digits.length === 10 && digits.startsWith("0")) n = "254" + digits.slice(1);
  else if (digits.length === 9 && /^[17]/.test(digits)) n = "254" + digits;
  else if (digits.length === 12 && digits.startsWith("254")) n = digits;
  else if (digits.length >= 10 && digits.length <= 15 && !digits.startsWith("0")) n = digits; // other countries, e.g. 256 (Uganda)
  else return null;
  if (n.startsWith("254") && !/^254[17]\d{8}$/.test(n)) return null;
  return n;
}

/** 254712345678 -> 0712 345 678 for display. */
export function formatPhone(n: string | null | undefined): string {
  if (!n) return "";
  if (/^254\d{9}$/.test(n)) return `0${n.slice(3, 6)} ${n.slice(6, 9)} ${n.slice(9)}`;
  return `+${n}`;
}

/**
 * Supabase Auth needs an email for password logins. Staff who log in with a
 * phone number get an internal address that never receives mail.
 */
export const PHONE_LOGIN_DOMAIN = "phone.ops.autotrucks.co.ke";

export function phoneLoginEmail(phone: string): string {
  return `${phone}@${PHONE_LOGIN_DOMAIN}`;
}

export function isPhoneLoginEmail(email: string | null | undefined): boolean {
  return !!email && email.endsWith(`@${PHONE_LOGIN_DOMAIN}`);
}
