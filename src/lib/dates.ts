// All business dates are in Africa/Nairobi (UTC+3, no daylight saving) and shown as dd/mm/yyyy.
export const TIME_ZONE = "Africa/Nairobi";

/** Today's business date in Nairobi as yyyy-mm-dd. */
export function todayISO(now: Date = new Date()): string {
  // en-CA formats as yyyy-mm-dd
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** Add days to a yyyy-mm-dd date. */
export function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

/** yyyy-mm-dd -> dd/mm/yyyy */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}

/** Timestamp -> dd/mm/yyyy HH:mm in Nairobi time. */
export function formatDateTime(ts: string | Date | null | undefined): string {
  if (!ts) return "";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TIME_ZONE,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(typeof ts === "string" ? new Date(ts) : ts);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("day")}/${get("month")}/${get("year")} ${get("hour")}:${get("minute")}`;
}
