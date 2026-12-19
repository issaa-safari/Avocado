// Stage 1B: whose visit it was (labels for client_site_visits.status) and the site check lists.
// Pure functions: no database, unit-tested in sites.test.ts.

export type VisitStatus =
  | "job"
  | "site"
  | "confirmed"
  | "not_linked"
  | "client_to_confirm"
  | "different_site"
  | "inside_smaller"
  | "geofence_changed"
  | "part_of_longer"
  | "marked_wrong";

export const VISIT_STATUS: Record<VisitStatus, { label: string; tone: "ok" | "warn" | "muted"; help: string }> = {
  job: { label: "From the job", tone: "ok", help: "The truck's job that day is for this client." },
  site: { label: "Only client of the site", tone: "ok", help: "No job that day; this site has one client." },
  confirmed: { label: "Confirmed", tone: "ok", help: "Someone chose the client." },
  not_linked: { label: "Site not linked", tone: "warn", help: "This site has no client yet. Waiting uses the default free hours." },
  client_to_confirm: { label: "Client to confirm", tone: "warn", help: "Several clients use this site and no job says which. Not charged." },
  different_site: { label: "Different site", tone: "warn", help: "The truck's job client is not linked to this site. Not charged." },
  inside_smaller: { label: "Inside a smaller site", tone: "muted", help: "The truck was inside a smaller site at the same time; that visit counts." },
  part_of_longer: { label: "Part of a longer visit", tone: "muted", help: "A short stop inside a bigger site during a longer visit there; the longer visit counts." },
  geofence_changed: { label: "Geofence changed", tone: "muted", help: "This geofence was renamed or reused in Wialon after the visit, so the place may be different. Not charged." },
  marked_wrong: { label: "Marked wrong", tone: "muted", help: "Someone marked this visit wrong. Not charged." },
};

export const isVisitStatus = (s: unknown): s is VisitStatus => typeof s === "string" && s in VISIT_STATUS;
/** Visits someone needs to sort out. */
export const NEEDS_DECISION: VisitStatus[] = ["client_to_confirm", "different_site"];

export type Geofence = {
  wialon_id: number;
  name: string;
  site_type: string;
  shape: "circle" | "polygon" | "line" | null;
  lat: number | null;
  lon: number | null;
  radius_m: number | null;
  points: [number, number][] | null;
};

const R = 6371000;
/** Metres between two points. */
export function distanceM(a: [number, number], b: [number, number]): number {
  const [la1, lo1, la2, lo2] = [a[0], a[1], b[0], b[1]].map((x) => (x * Math.PI) / 180);
  const h = Math.sin((la2 - la1) / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin((lo2 - lo1) / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Area in m² (same rule as app.geofence_area_m2). Null when the shape is unknown. */
export function areaM2(g: Pick<Geofence, "shape" | "radius_m" | "points">): number | null {
  if (g.shape === "circle") return g.radius_m && g.radius_m > 0 ? Math.PI * g.radius_m ** 2 : null;
  const p = g.points;
  if (!p || p.length < 2) return null;
  const la0 = (p[0][0] * Math.PI) / 180;
  const xy = p.map(([la, lo]) => [((lo * Math.PI) / 180) * Math.cos(la0) * R, ((la * Math.PI) / 180) * R]);
  let s = 0, len = 0;
  for (let i = 0; i < xy.length; i++) {
    const [x1, y1] = xy[i], [x2, y2] = xy[(i + 1) % xy.length];
    s += x1 * y2 - x2 * y1;
    if (i < xy.length - 1) len += Math.hypot(x2 - x1, y2 - y1);
  }
  if (g.shape === "line") return g.radius_m && g.radius_m > 0 ? len * g.radius_m : null;
  return Math.abs(s) / 2 || null;
}

/** A circle around the shape: centre and the farthest point (for "may overlap"). */
export function boundingCircle(g: Geofence): { c: [number, number]; r: number } | null {
  if (g.shape === "circle") return g.lat != null && g.lon != null && g.radius_m ? { c: [g.lat, g.lon], r: g.radius_m } : null;
  const p = g.points;
  if (!p?.length) return null;
  const c: [number, number] = [p.reduce((s, x) => s + x[0], 0) / p.length, p.reduce((s, x) => s + x[1], 0) / p.length];
  return { c, r: Math.max(...p.map((x) => distanceM(c, x))) + (g.shape === "line" ? (g.radius_m ?? 0) / 2 : 0) };
}

export const nameKey = (s: string) => s.toLowerCase().replace(/^(cust|cyst)\b[\s\-:]*/, "").replace(/[^a-z0-9]+/g, "");

export type CoVisit = { geofence_a: number; geofence_b: number; visits: number; last_seen: string };
export type CheckItem = { kind: "overlap" | "duplicate" | "unnamed" | "wrong_type" | "no_shape"; ids: number[]; text: string; detail: string };

const UNNAMED = /^(new geofence|geofence|unnamed|untitled|zone)\s*\d*$/i;
const ACTIVE = new Set(["customer", "loading", "yard", "border"]);

/**
 * The site check lists:
 *  - overlap: trucks were inside both at the same time (from visits), or the shapes may overlap. Same time: the smaller counts; a short stop inside a longer visit: the longer counts.
 *  - duplicate: the same name, or nearly the same circle
 *  - unnamed, no shape
 *  - wrong_type: named CUST but not a customer site (ask; never changed here)
 */
export function siteChecks(geofences: Geofence[], coVisits: CoVisit[]): CheckItem[] {
  const out: CheckItem[] = [];
  const by = new Map(geofences.map((g) => [g.wialon_id, g]));
  const size = (g: Geofence | undefined) => (g ? areaM2(g) : null);
  const smaller = (a?: Geofence, b?: Geofence) => {
    const sa = size(a), sb = size(b);
    if (sa == null || sb == null) return "Size unknown (no shape from Wialon): fix in Wialon.";
    return `${(sa <= sb ? a : b)!.name} is smaller: it counts when both visits cover the same time; a short stop there during a longer visit counts as part of the longer one.`;
  };
  const seen = new Set<string>();
  for (const v of coVisits) {
    const a = by.get(v.geofence_a), b = by.get(v.geofence_b);
    seen.add(`${v.geofence_a}-${v.geofence_b}`);
    out.push({ kind: "overlap", ids: [v.geofence_a, v.geofence_b], text: `${a?.name ?? v.geofence_a} and ${b?.name ?? v.geofence_b}`,
      detail: `Trucks inside both at once: ${v.visits === 1 ? "once" : `${v.visits} times`}. ${smaller(a, b)}` });
  }
  const live = geofences.filter((g) => ACTIVE.has(g.site_type));
  for (let i = 0; i < live.length; i++) {
    for (let j = i + 1; j < live.length; j++) {
      const a = live[i], b = live[j];
      const [lo, hi] = a.wialon_id < b.wialon_id ? [a, b] : [b, a];
      const ca = boundingCircle(a), cb = boundingCircle(b);
      const d = ca && cb ? distanceM(ca.c, cb.c) : null;
      if (nameKey(a.name) && nameKey(a.name) === nameKey(b.name)) {
        out.push({ kind: "duplicate", ids: [lo.wialon_id, hi.wialon_id], text: `${lo.name} and ${hi.name}`, detail: "Same name." });
      } else if (a.shape === "circle" && b.shape === "circle" && d != null && d < 50 && ca && cb && Math.abs(ca.r - cb.r) <= 0.2 * Math.max(ca.r, cb.r)) {
        out.push({ kind: "duplicate", ids: [lo.wialon_id, hi.wialon_id], text: `${lo.name} and ${hi.name}`, detail: `Nearly the same circle (${Math.round(d)} m apart).` });
      }
      if (!seen.has(`${lo.wialon_id}-${hi.wialon_id}`) && d != null && ca && cb && d < ca.r + cb.r) {
        out.push({ kind: "overlap", ids: [lo.wialon_id, hi.wialon_id], text: `${lo.name} and ${hi.name}`,
          detail: `The shapes may overlap (no truck inside both yet). ${smaller(lo, hi)}` });
      }
    }
  }
  for (const g of geofences) {
    if (!g.name.trim() || UNNAMED.test(g.name.trim())) out.push({ kind: "unnamed", ids: [g.wialon_id], text: g.name || `#${g.wialon_id}`, detail: "Give it a real name in Wialon." });
    if (ACTIVE.has(g.site_type) && areaM2(g) == null) out.push({ kind: "no_shape", ids: [g.wialon_id], text: g.name, detail: "Wialon sent no shape: size and map unknown." });
    if (/^\s*cu?st\b/i.test(g.name) && g.site_type !== "customer") {
      out.push({ kind: "wrong_type", ids: [g.wialon_id], text: g.name, detail: `Named CUST but marked "${g.site_type}". Customer site or ${g.site_type}? Tell me.` });
    }
  }
  return out;
}
