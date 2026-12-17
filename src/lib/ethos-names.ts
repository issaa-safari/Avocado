// Suggestions for mapping Ethos names to Ops records. Suggestions only: a person confirms each one.

/** Capitals, spaces and punctuation ignored. */
export const nameKey = (s: string | null | undefined) => (s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

// Words that say nothing about who the company is.
const NOISE = new Set([
  "LTD", "LIMITED", "LIMTED", "CO", "COMPANY", "EPZ", "SEZ", "KES", "USD", "AC", "MSA", "THE", "AND", "OF", "PLC", "PSC", "U", "EA", "KENYA", "UG",
  "HOLDING", "HOLDINGS", "GROUP", "INVESTMENT", "INVESTMENTS", "ENTERPRISES", "INTERNATIONAL", "TRADE", "CORPORATION", "OFFICE",
]);
export const words = (s: string) =>
  s.toUpperCase().replace(/[^A-Z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 1 && !NOISE.has(w));

function lev(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length || !b.length) return Math.max(a.length, b.length);
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
const ratio = (a: string, b: string) => (a.length + b.length ? 1 - lev(a, b) / Math.max(a.length, b.length) : 0);

/** 0..1: how alike two names are, ignoring capitals, punctuation and words like LTD / KES AC. */
export function nameScore(a: string, b: string): number {
  if (!a || !b) return 0;
  if (nameKey(a) === nameKey(b)) return 1;
  const wa = words(a), wb = words(b);
  if (!wa.length || !wb.length) return ratio(nameKey(a), nameKey(b)) * 0.8;
  // each meaningful word matched to its closest word on the other side (typos allowed)
  const best = (w: string, other: string[]) => Math.max(...other.map((o) => (o === w ? 1 : o.startsWith(w) || w.startsWith(o) ? 0.85 : ratio(w, o))));
  const sa = wa.reduce((s, w) => s + best(w, wb), 0) / wa.length;
  const sb = wb.reduce((s, w) => s + best(w, wa), 0) / wb.length;
  const whole = ratio(wa.join(""), wb.join(""));
  return Math.max(whole, (sa + sb) / 2 - 0.02);
}

export type Closest<T> = { item: T; score: number; exact: boolean };

/** The closest item by name, if it is close enough to show. */
export function closest<T>(name: string, items: T[], label: (t: T) => string, min = 0.62): Closest<T> | null {
  let top: Closest<T> | null = null;
  for (const item of items) {
    const l = label(item);
    const score = nameScore(name, l);
    if (!top || score > top.score) top = { item, score, exact: nameKey(name) === nameKey(l) };
  }
  return top && top.score >= min ? top : null;
}

/** Close enough for a one-tap "Yes": an exact name, or very alike. Weaker matches are shown, not offered. */
export const STRONG = 0.85;
export const isStrong = (c: { score: number; exact: boolean } | null) => !!c && (c.exact || c.score >= STRONG);

/** Banks, "TO ORDER" and Autoports are not cargo owners (FINAL SPEC). A suggestion; staff confirm. */
export function notOwnerReason(name: string): string | null {
  const k = nameKey(name);
  if (/BANK/.test(k)) return "A bank";
  if (k === "TOORDER") return "\"TO ORDER\"";
  if (/^AUTOPORTS|^AUTOPORTSFREIGHT/.test(k)) return "Autoports";
  return null;
}

/** Ethos trailer as typed -> plate as Ops stores it. */
export const trailerPlate = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
