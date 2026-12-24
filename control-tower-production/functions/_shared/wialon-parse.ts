/* eslint-disable -- Deno source, kept exactly as deployed below line 2. */
// @ts-nocheck
// Pure helpers for Wialon report results (no Deno APIs: unit-tested with vitest in src/lib/wialon-parse.test.ts).

/** A report cell: plain text, or an object with text (t), unix time (v) and position (y = lat, x = lon). */
export type Cell = string | { t?: string; v?: number; y?: number; x?: number; u?: number } | null | undefined;
export type Row = { c: Cell[]; r?: Row[] };

export const text = (c: Cell): string => (c == null ? "" : typeof c === "string" ? c : (c.t ?? ""));

/** "21.35 km", "39 km/h", {t: "86 km/h"} → number; "-----" → 0 */
export function num(c: Cell): number {
  const m = text(c).replace(/,/g, "").match(/-?\d+(\.\d+)?/);
  return m ? Number(m[0]) : 0;
}

/** "3:31:53", "2 days 1:05:00", "1 day 0:00:10" → hours; "-----" → 0 */
export function hours(c: Cell): number {
  const s = text(c);
  const days = s.match(/(\d+)\s*days?/);
  const hms = s.match(/(\d+):(\d{2}):(\d{2})\s*$/);
  if (!days && !hms) return 0;
  const d = days ? Number(days[1]) : 0;
  return d * 24 + (hms ? Number(hms[1]) + Number(hms[2]) / 60 + Number(hms[3]) / 3600 : 0);
}

/** time cell → ISO string, or null when there is none ("-----") */
export function time(c: Cell): string | null {
  return c && typeof c === "object" && typeof c.v === "number" && c.v > 0 ? new Date(c.v * 1000).toISOString() : null;
}

export function position(c: Cell): { lat: number; lon: number } | null {
  return c && typeof c === "object" && typeof c.y === "number" && typeof c.x === "number" ? { lat: c.y, lon: c.x } : null;
}

/** Nairobi (UTC+3, no daylight saving) calendar day → unix seconds [from, to]. */
export function dayBounds(date: string): { from: number; to: number } {
  const [y, m, d] = date.split("-").map(Number);
  const from = Date.UTC(y, m - 1, d) / 1000 - 3 * 3600;
  return { from, to: from + 86399 };
}

/** Today's date in Nairobi, YYYY-MM-DD. */
export function nairobiDate(now = new Date(), offsetDays = 0): string {
  return new Date(now.getTime() + 3 * 3600 * 1000 + offsetDays * 86400 * 1000).toISOString().slice(0, 10);
}

/** Night is 20:00-05:00: the parts of `date` from 00:00 to 05:00 and from 20:00 to midnight, cut at `until`. */
export function nightIntervals(date: string, until: number): { from: number; to: number }[] {
  const { from } = dayBounds(date);
  return [
    { from, to: from + 5 * 3600 - 1 },
    { from: from + 20 * 3600, to: from + 86399 },
  ]
    .map((i) => ({ from: i.from, to: Math.min(i.to, until) }))
    .filter((i) => i.to > i.from);
}

export type Visit = { unit: string; geofence_id: number; geofence_name: string; arrived_at: string; left_at: string; ongoing: boolean };

/** A stop is "outside geofences" unless half of it or more was inside a geofence visit of the same unit. */
export function outsideGeofences(stop: { from: number; to: number }, visits: { from: number; to: number }[]): boolean {
  const len = Math.max(stop.to - stop.from, 1);
  let inside = 0;
  for (const v of visits) inside += Math.max(0, Math.min(stop.to, v.to) - Math.max(stop.from, v.from));
  return inside / len < 0.5;
}

const SCH = { f1: 0, f2: 0, t1: 0, t2: 0, m: 0, y: 0, w: 0, fl: 0 };
const table = (n: string, c: string[], p = "", f = 4368) => ({ n, l: n, c: c.join(","), cl: c.join(","), cp: "", s: "", sl: "", p, sch: SCH, f });

/** Report template (sent inline, id 0) for a unit group: one row per unit, detail rows under each. */
export function dayTemplate(geozones: string) {
  return {
    id: 0,
    n: "Ops app daily",
    ct: "avl_unit_group",
    p: JSON.stringify({ address_format: "1490092032_10_5", time_format: "%Y-%m-%E_%H:%M:%S", us_units: 0 }),
    tbl: [
      table("unit_group_generic", ["mileage", "in_motion", "eh", "max_speed"], "", 4112),
      table("unit_group_trips", ["time_begin", "time_end"], "", 4112),
      table("unit_group_zones_visit", ["zone_name", "time_begin", "time_end", "duration_in"], JSON.stringify({ geozones })),
      table("unit_group_stays", ["time_begin", "time_end", "duration", "location"], JSON.stringify({ duration: { min: 7200, flags: 1 } })),
      table("unit_group_speedings", ["time_begin", "location_begin", "duration", "max_speed", "speed_limit"]),
      // job control: stops of 30 minutes or more, and each trip with its km
      table("unit_group_stays", ["time_begin", "time_end", "duration", "location"], JSON.stringify({ duration: { min: 1800, flags: 1 } })),
      table("unit_group_trips", ["time_begin", "time_end", "mileage"]),
    ],
  };
}

export function nightTemplate() {
  return {
    id: 0,
    n: "Ops app night km",
    ct: "avl_unit_group",
    p: JSON.stringify({ us_units: 0 }),
    tbl: [table("unit_group_trips", ["mileage"], "", 4112)],
  };
}

/** Turn the five tables of dayTemplate (rows at level 2) into what gps_ingest takes. */
export function parseDay(
  date: string,
  tables: Row[][],
  night: Map<string, number>,
  unitIdByName: Map<string, string>,
  zoneIdByName: Map<string, number>,
  window: { to: number; now: number },
) {
  const [gen, trips, zones, stays, speeds, stays30, tripList] = tables;
  const unitOf = (r: Row) => unitIdByName.get(text(r.c[1]).trim()) ?? null;

  const firstLast = new Map<string, { first: string | null; last: string | null }>();
  for (const r of trips ?? []) {
    const u = unitOf(r);
    if (u) firstLast.set(u, { first: time(r.c[2]), last: time(r.c[3]) });
  }

  const daily = [];
  for (const r of gen ?? []) {
    const u = unitOf(r);
    if (!u) continue;
    const driving = hours(r.c[3]);
    const engine = hours(r.c[4]);
    daily.push({
      unit: u,
      date,
      km: num(r.c[2]),
      driving_hours: round2(driving),
      engine_hours: round2(engine),
      idle_hours: round2(Math.max(engine - driving, 0)),
      max_speed: num(r.c[5]),
      first_move: firstLast.get(u)?.first ?? null,
      last_move: firstLast.get(u)?.last ?? null,
      night_km: night.get(u) ?? 0,
    });
  }

  // still inside when the window ends near now
  const live = window.now - window.to < 15 * 60;
  const visits: Visit[] = [];
  const spans = new Map<string, { from: number; to: number }[]>();
  const zoneSpans = new Map<string, { id: number; from: number; to: number }[]>();
  for (const r of zones ?? []) {
    const u = unitOf(r);
    if (!u) continue;
    for (const s of r.r ?? []) {
      const name = text(s.c[2]).trim();
      const a = s.c[3], b = s.c[4];
      const from = typeof a === "object" && a ? a.v ?? 0 : 0;
      const to = typeof b === "object" && b ? b.v ?? 0 : 0;
      if (!name || name === "Outside geofences" || !from || !to) continue;
      if (!spans.has(u)) spans.set(u, []);
      spans.get(u)!.push({ from, to });
      const id = zoneIdByName.get(name);
      if (id == null) continue;
      if (!zoneSpans.has(u)) zoneSpans.set(u, []);
      zoneSpans.get(u)!.push({ id, from, to });
      visits.push({
        unit: u,
        geofence_id: id,
        geofence_name: name,
        arrived_at: new Date(from * 1000).toISOString(),
        left_at: new Date(to * 1000).toISOString(),
        ongoing: live && window.to - to < 10 * 60,
      });
    }
  }

  const events = [];
  for (const r of stays ?? []) {
    const u = unitOf(r);
    if (!u) continue;
    for (const s of r.r ?? []) {
      const a = s.c[2], b = s.c[3];
      const from = typeof a === "object" && a ? a.v ?? 0 : 0;
      const to = typeof b === "object" && b ? b.v ?? 0 : 0;
      if (!from || !to || to - from < 7200) continue;
      if (!outsideGeofences({ from, to }, spans.get(u) ?? [])) continue;
      const p = position(s.c[5]);
      events.push({ unit: u, kind: "long_stop", started_at: iso(from), ended_at: iso(to), place: text(s.c[5]) || null, lat: p?.lat ?? null, lon: p?.lon ?? null });
    }
  }
  for (const r of speeds ?? []) {
    const u = unitOf(r);
    if (!u) continue;
    for (const s of r.r ?? []) {
      const a = s.c[2];
      const from = typeof a === "object" && a ? a.v ?? 0 : 0;
      if (!from) continue;
      const p = position(s.c[3]) ?? position(a);
      events.push({
        unit: u,
        kind: "speeding",
        started_at: iso(from),
        ended_at: iso(from + Math.round(hours(s.c[4]) * 3600)),
        max_speed: num(s.c[5]),
        place: text(s.c[3]) || null,
        lat: p?.lat ?? null,
        lon: p?.lon ?? null,
      });
    }
  }
  // job control: 30-minute stops with the geofences covering half of each stop or more, and trips with km
  const stops = [];
  for (const r of stays30 ?? []) {
    const u = unitOf(r);
    if (!u) continue;
    for (const s of r.r ?? []) {
      const a = s.c[2], b = s.c[3];
      const from = typeof a === "object" && a ? a.v ?? 0 : 0;
      const to = typeof b === "object" && b ? b.v ?? 0 : 0;
      if (!from || !to || to - from < 1800) continue;
      const p = position(s.c[5]);
      stops.push({ unit: u, started_at: iso(from), ended_at: iso(to), geofence_ids: coveringZones({ from, to }, zoneSpans.get(u) ?? []), place: text(s.c[5]) || null, lat: p?.lat ?? null, lon: p?.lon ?? null });
    }
  }
  const tripRows = [];
  for (const r of tripList ?? []) {
    const u = unitOf(r);
    if (!u) continue;
    for (const s of r.r ?? []) {
      const a = s.c[2], b = s.c[3];
      const from = typeof a === "object" && a ? a.v ?? 0 : 0;
      const to = typeof b === "object" && b ? b.v ?? 0 : 0;
      if (!from || !to) continue;
      tripRows.push({ unit: u, started_at: iso(from), ended_at: iso(to), km: num(s.c[4]) });
    }
  }
  return { daily, visits, events, stops, trips: tripRows };
}

/** Geofences (ids) that cover half of a stop or more. */
export function coveringZones(stop: { from: number; to: number }, spans: { id: number; from: number; to: number }[]): number[] {
  const len = Math.max(stop.to - stop.from, 1);
  const byId = new Map<number, number>();
  for (const v of spans) byId.set(v.id, (byId.get(v.id) ?? 0) + Math.max(0, Math.min(stop.to, v.to) - Math.max(stop.from, v.from)));
  return [...byId].filter(([, t]) => t / len >= 0.5).map(([id]) => id).sort((a, b) => a - b);
}

/** night km per unit from the night template's rows, summed over its intervals */
export function addNightKm(into: Map<string, number>, rows: Row[], unitIdByName: Map<string, string>) {
  for (const r of rows) {
    const u = unitIdByName.get(text(r.c[1]).trim());
    if (u) into.set(u, round1((into.get(u) ?? 0) + num(r.c[2])));
  }
}

const iso = (s: number) => new Date(s * 1000).toISOString();
const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** A geofence as resource/get_zone_data returns it with flags 0x1f (t: 1 line, 2 polygon, 3 circle). */
export type WialonZone = {
  id: number;
  n: string;
  t: number;
  w: number;
  ct?: number;
  p?: { x: number; y: number; r?: number }[];
  b?: { min_x: number; min_y: number; max_x: number; max_y: number; cen_x: number; cen_y: number };
};

/** What gps_ingest stores for a geofence: name plus its shape (points as [lat, lon], 5 decimals = about 1 m). */
export function zoneShape(z: WialonZone) {
  const r5 = (v: number) => Math.round(v * 1e5) / 1e5;
  const p = z.p ?? [];
  const base = { id: z.id, name: z.n };
  if (z.t === 3 && p[0]) return { ...base, shape: "circle", lat: r5(p[0].y), lon: r5(p[0].x), radius_m: Math.round(p[0].r ?? z.w) };
  if ((z.t === 2 || z.t === 1) && p.length) {
    const lat = z.b ? z.b.cen_y : p.reduce((s, q) => s + q.y, 0) / p.length;
    const lon = z.b ? z.b.cen_x : p.reduce((s, q) => s + q.x, 0) / p.length;
    return {
      ...base,
      shape: z.t === 2 ? "polygon" : "line",
      lat: r5(lat),
      lon: r5(lon),
      radius_m: z.t === 1 ? Math.round(z.w) : null,
      points: p.map((q) => [r5(q.y), r5(q.x)]),
    };
  }
  return base;
}
