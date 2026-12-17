// Geofence gaps: places where trucks stop outside known sites, grouped, ranked and with a suggested fix.
// Pure functions only (no database): the loader is geofence-gaps-data.ts. "Known site" means the same as in
// Job control (job-control-settings.ts), so a gap here is a stop that Job control treats as "30-min stop".
import { JOB_CONTROL } from "./job-control-settings";

export const GAPS = {
  /** Stops this close to each other (chained) are one place. */
  groupMetres: 300,
  /** A place this close to the edge of a known geofence: make that geofence bigger instead of adding one. */
  biggerMetres: 500,
  /** Places with less than this many truck-hours and only one truck are left out (one-off stops). */
  minHours: 1,
  /** Suggested radius for a new geofence: the farthest stop plus this, rounded up to 50 m, within the limits. */
  marginMetres: 50,
  minRadius: 100,
  maxRadius: 1000,
  /** Days shown when none is picked, and the choices. */
  defaultDays: 7,
  dayChoices: [3, 7, 14, 30] as readonly number[],
  /** A truck whose last position is this close to a place, at under this speed, is "there now". */
  nowMetres: 300,
  nowMaxSpeed: 5,
} as const;

export type Shape = "circle" | "polygon" | "line";
export type GapGeofence = {
  wialon_id: number;
  name: string;
  type: string;
  locked: boolean;
  shape: Shape | null;
  lat: number | null;
  lon: number | null;
  radius_m: number | null;
  points: [number, number][] | null;
};
export type GapStop = {
  truck_id: string;
  plate: string;
  started_at: string;
  ended_at: string;
  minutes: number;
  lat: number;
  lon: number;
  place: string | null;
  /** gps_stops (30 min+, with the geofences it was in) or a 2-hour long stop from gps_events. */
  geofence_ids: number[] | null;
};
export type GapIgnore = { id: string; lat: number; lon: number; radius_m: number; reason: string; created_at: string; by: string | null };
export type GapPosition = { truck_id: string; plate: string; lat: number; lon: number; speed: number; at: string };

export type Suggestion =
  | { kind: "new"; radius: number }
  /** inside: the place's centre is already inside the geofence (its shape in Wialon needs checking, not a bigger size). */
  | { kind: "bigger"; geofence: string; metres: number; radius: number | null; inside?: boolean }
  | { kind: "type"; geofence: string; type: string };

export type Gap = {
  key: string;
  lat: number;
  lon: number;
  stops: number;
  trucks: string[];
  hours: number;
  longestHours: number;
  days: number;
  first: string;
  last: string;
  place: string | null;
  /** Farthest stop from the centre (m). */
  spread: number;
  nearest: { name: string; metres: number } | null;
  suggestion: Suggestion;
  now: string[];
  ignored: GapIgnore | null;
};

export type Duplicate = { inner: string; outer: string };

// ---------------------------------------------------------------------------
// Geometry (flat earth around the point: fine for a few km)
// ---------------------------------------------------------------------------
const M = 111320;
type P = { lat: number; lon: number };

export function metres(a: P, b: P): number {
  const k = Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
  return Math.hypot((a.lon - b.lon) * M * k, (a.lat - b.lat) * M);
}

function xy(p: P, o: P): [number, number] {
  return [(p.lon - o.lon) * M * Math.cos((o.lat * Math.PI) / 180), (p.lat - o.lat) * M];
}

function segment(p: P, a: P, b: P): number {
  const [ax, ay] = xy(a, p);
  const [bx, by] = xy(b, p);
  const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, (-ax * dx - ay * dy) / l)) : 0;
  return Math.hypot(ax + t * dx, ay + t * dy);
}

const pts = (g: GapGeofence): P[] => (g.points ?? []).map(([lat, lon]) => ({ lat, lon }));

/** Metres from the geofence's edge: negative inside, positive outside; null when the shape isn't known. */
export function edgeMetres(g: GapGeofence, p: P): number | null {
  if (g.shape === "circle") return g.lat == null || g.lon == null || g.radius_m == null ? null : metres(p, { lat: g.lat, lon: g.lon }) - g.radius_m;
  const v = pts(g);
  if (!v.length) return null;
  if (g.shape === "line") {
    const d = v.length === 1 ? metres(p, v[0]) : Math.min(...v.slice(1).map((b, i) => segment(p, v[i], b)));
    return d - (g.radius_m ?? 0) / 2;
  }
  const edge = Math.min(...v.map((a, i) => segment(p, a, v[(i + 1) % v.length])));
  let inside = false;
  for (let i = 0, j = v.length - 1; i < v.length; j = i++) {
    if (v[i].lat > p.lat !== v[j].lat > p.lat && p.lon < ((v[j].lon - v[i].lon) * (p.lat - v[i].lat)) / (v[j].lat - v[i].lat) + v[i].lon) inside = !inside;
  }
  return inside ? -edge : edge;
}

// ---------------------------------------------------------------------------
// Which stops are gaps
// ---------------------------------------------------------------------------
export function knownSiteIds(geofences: GapGeofence[], s = JOB_CONTROL): Set<number> {
  return new Set(geofences.filter((g) => s.knownSiteTypes.includes(g.type) && !s.notKnownSites.includes(g.name)).map((g) => g.wialon_id));
}

/**
 * Stops outside known sites. 30-minute stops count when none of their geofences is a known site (as in Job control);
 * a 2-hour long stop counts only where no 30-minute stop of the same truck overlaps it, so the same stop is not
 * counted twice. Both kinds carry the geofences from the shared rule (stop-visits.ts: at least half inside a visit),
 * so a long stop inside a known site's visit is left out too. Stops with no position are left out.
 */
export function gapStops(stops: GapStop[], longStops: GapStop[], known: Set<number>): GapStop[] {
  const ms = (t: string) => Date.parse(t);
  const byTruck = new Map<string, GapStop[]>();
  for (const s of stops) byTruck.set(s.truck_id, [...(byTruck.get(s.truck_id) ?? []), s]);
  const outside = stops.filter((s) => !(s.geofence_ids ?? []).some((g) => known.has(g)));
  const extra = longStops.filter(
    (l) =>
      !(l.geofence_ids ?? []).some((g) => known.has(g)) &&
      !(byTruck.get(l.truck_id) ?? []).some((s) => ms(s.started_at) < ms(l.ended_at) && ms(s.ended_at) > ms(l.started_at)),
  );
  return [...outside, ...extra].filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon));
}

// ---------------------------------------------------------------------------
// Grouping and suggestions
// ---------------------------------------------------------------------------
/** Stops within `within` metres of each other, chained, are one group. */
export function groupStops<T extends P>(stops: T[], within: number = GAPS.groupMetres): T[][] {
  const parent = stops.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  // sort by latitude so only near neighbours are compared
  const order = stops.map((_, i) => i).sort((a, b) => stops[a].lat - stops[b].lat);
  const dLat = within / M;
  for (let x = 0; x < order.length; x++) {
    for (let y = x + 1; y < order.length && stops[order[y]].lat - stops[order[x]].lat <= dLat; y++) {
      if (metres(stops[order[x]], stops[order[y]]) <= within) parent[find(order[x])] = find(order[y]);
    }
  }
  const groups = new Map<number, T[]>();
  stops.forEach((s, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), s]));
  return [...groups.values()];
}

const roundUp = (n: number, step: number) => Math.ceil(n / step) * step;
export const newRadius = (spread: number) => Math.min(GAPS.maxRadius, Math.max(GAPS.minRadius, roundUp(spread + GAPS.marginMetres, 50)));

/** "Old Mombasa Road, Nairobi" from the most common address of the group. */
function commonPlace(places: (string | null)[]): string | null {
  const count = new Map<string, number>();
  for (const p of places) {
    const short = p?.split(",").slice(0, 2).join(",").trim();
    if (short) count.set(short, (count.get(short) ?? 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

const nairobiDay = (t: string) => new Date(Date.parse(t) + 3 * 3600000).toISOString().slice(0, 10);

export function suggestFix(centre: P, spread: number, geofences: GapGeofence[], known: Set<number>, insideIds: number[] = [], s = JOB_CONTROL): {
  suggestion: Suggestion;
  nearest: { name: string; metres: number } | null;
} {
  const shaped = geofences.filter((g) => !s.notKnownSites.includes(g.name)).map((g) => ({ g, d: edgeMetres(g, centre) })).filter((x) => x.d != null) as {
    g: GapGeofence;
    d: number;
  }[];
  // inside a geofence that isn't a known site (type "other"): giving it a type is enough
  // (from the shape, or from the geofences the stops were recorded in, which works before shapes are synced)
  const isOther = (g: GapGeofence) => !known.has(g.wialon_id) && !g.locked && !s.notKnownSites.includes(g.name);
  const inOther =
    shaped.filter((x) => x.d <= 0 && isOther(x.g)).sort((a, b) => a.d - b.d)[0] ??
    insideIds.map((id) => geofences.find((g) => g.wialon_id === id)).filter((g): g is GapGeofence => !!g && isOther(g)).map((g) => ({ g }))[0];
  const nearKnown = shaped.filter((x) => known.has(x.g.wialon_id)).sort((a, b) => a.d - b.d)[0];
  const nearest = nearKnown ? { name: nearKnown.g.name, metres: Math.max(0, Math.round(nearKnown.d)) } : null;
  if (inOther) return { suggestion: { kind: "type", geofence: inOther.g.name, type: inOther.g.type }, nearest };
  if (nearKnown && nearKnown.d <= GAPS.biggerMetres) {
    const g = nearKnown.g;
    const radius = g.shape === "circle" && g.lat != null && g.lon != null ? roundUp(metres(centre, { lat: g.lat, lon: g.lon }) + spread + GAPS.marginMetres, 50) : null;
    // centre already inside: never a negative size; ask to check the shape instead
    if (nearKnown.d <= 0) return { suggestion: { kind: "bigger", geofence: g.name, metres: 0, radius: null, inside: true }, nearest };
    return { suggestion: { kind: "bigger", geofence: g.name, metres: Math.max(0, Math.round(nearKnown.d + spread)), radius }, nearest };
  }
  return { suggestion: { kind: "new", radius: newRadius(spread) }, nearest };
}

/** The gaps, worst first (truck-hours), and the ones marked ignore. */
export function findGaps(input: {
  stops: GapStop[];
  longStops: GapStop[];
  geofences: GapGeofence[];
  ignores: GapIgnore[];
  positions: GapPosition[];
}): { gaps: Gap[]; ignored: Gap[] } {
  const known = knownSiteIds(input.geofences);
  const groups = groupStops(gapStops(input.stops, input.longStops, known));
  const all: Gap[] = [];
  for (const g of groups) {
    const hours = g.reduce((s, x) => s + x.minutes, 0) / 60;
    const trucks = [...new Set(g.map((x) => x.plate))].sort();
    if (hours < GAPS.minHours && trucks.length < 2) continue;
    const centre = { lat: g.reduce((s, x) => s + x.lat, 0) / g.length, lon: g.reduce((s, x) => s + x.lon, 0) / g.length };
    const spread = Math.round(Math.max(...g.map((x) => metres(centre, x))));
    // geofences that half the group's stops or more were recorded in, most often first
    const seen = new Map<number, number>();
    for (const x of g) for (const id of new Set(x.geofence_ids ?? [])) seen.set(id, (seen.get(id) ?? 0) + 1);
    const insideIds = [...seen].filter(([, c]) => c * 2 >= g.length).sort((a, b) => b[1] - a[1]).map(([id]) => id);
    const { suggestion, nearest } = suggestFix(centre, spread, input.geofences, known, insideIds);
    const times = g.map((x) => x.started_at).sort();
    const r5 = (v: number) => Math.round(v * 1e5) / 1e5;
    all.push({
      key: `${r5(centre.lat)},${r5(centre.lon)}`,
      lat: r5(centre.lat),
      lon: r5(centre.lon),
      stops: g.length,
      trucks,
      hours: Math.round(hours * 10) / 10,
      longestHours: Math.round((Math.max(...g.map((x) => x.minutes)) / 60) * 10) / 10,
      days: new Set(g.map((x) => nairobiDay(x.started_at))).size,
      first: times[0],
      last: g.map((x) => x.ended_at).sort().at(-1)!,
      place: commonPlace(g.map((x) => x.place)),
      spread,
      nearest,
      suggestion,
      now: input.positions
        .filter((p) => p.speed <= GAPS.nowMaxSpeed && metres(centre, p) <= Math.max(GAPS.nowMetres, spread))
        .map((p) => p.plate)
        .sort(),
      ignored: input.ignores.find((i) => metres(centre, i) <= i.radius_m) ?? null,
    });
  }
  all.sort((a, b) => b.hours - a.hours || b.trucks.length - a.trucks.length);
  return { gaps: all.filter((x) => !x.ignored), ignored: all.filter((x) => x.ignored) };
}

// ---------------------------------------------------------------------------
// Geofence checks
// ---------------------------------------------------------------------------
/** Is geofence a wholly inside geofence b? (checked on its edge: circle → 16 points round it). */
function within(a: GapGeofence, b: GapGeofence): boolean {
  let edge: P[];
  if (a.shape === "circle") {
    if (a.lat == null || a.lon == null || a.radius_m == null) return false;
    const c = { lat: a.lat, lon: a.lon }, r = a.radius_m;
    edge = Array.from({ length: 16 }, (_, i) => {
      const t = (i / 16) * 2 * Math.PI;
      return { lat: c.lat + (r * Math.sin(t)) / M, lon: c.lon + (r * Math.cos(t)) / (M * Math.cos((c.lat * Math.PI) / 180)) };
    });
  } else edge = pts(a);
  if (!edge.length || b.shape === "line") return false;
  return edge.every((p) => {
    const d = edgeMetres(b, p);
    return d != null && d <= 10;
  });
}

/**
 * Geofences lying wholly inside another: a stop inside both counts twice. Leaves out geofences already set aside
 * by hand ("other", locked) and the ones that never count (Nairobi).
 */
export function duplicates(geofences: GapGeofence[], s = JOB_CONTROL): Duplicate[] {
  const live = geofences.filter((g) => g.shape && !(g.locked && g.type === "other") && !s.notKnownSites.includes(g.name));
  const out: Duplicate[] = [];
  for (const a of live) for (const b of live) if (a.wialon_id !== b.wialon_id && within(a, b)) out.push({ inner: a.name, outer: b.name });
  return out.sort((x, y) => x.inner.localeCompare(y.inner));
}

/** Geofences the app still has but Wialon no longer sends (no shape), once shapes have been synced at all. */
export function goneFromWialon(geofences: GapGeofence[]): string[] {
  if (!geofences.some((g) => g.shape)) return [];
  return geofences.filter((g) => !g.shape && !(g.locked && g.type === "other")).map((g) => g.name).sort();
}

/** "New geofence, about 250 m round" / "Make ICD - Embakasi bigger (+320 m)" / "Give Mlolongo a site type". */
export function suggestionText(s: Suggestion): string {
  if (s.kind === "new") return `New geofence, about ${s.radius} m radius`;
  if (s.kind === "bigger" && s.inside) return `Inside ${s.geofence}: check its shape in Wialon`;
  if (s.kind === "bigger") return `Make ${s.geofence} bigger${s.radius ? `: about ${s.radius} m radius` : ` (by about ${s.metres} m)`}`;
  return `Inside ${s.geofence}, which isn't a known site: give it a site type`;
}
