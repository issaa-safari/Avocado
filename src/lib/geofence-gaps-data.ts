// Server-side loader for the Geofence gaps page.
import type { createClient } from "./supabase/server";
import { indexVisits, stopGeofences } from "./stop-visits";
import {
  duplicates,
  findGaps,
  goneFromWialon,
  type Duplicate,
  type Gap,
  type GapGeofence,
  type GapIgnore,
  type GapPosition,
  type GapStop,
} from "./geofence-gaps";

type Supabase = Awaited<ReturnType<typeof createClient>>;
type Page<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;

/** Supabase returns at most 1,000 rows a request: read every page. */
async function all<T>(build: (from: number, to: number) => Page<T>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if ((data ?? []).length < 1000) return out;
  }
}

const one = <T,>(x: T | T[] | null | undefined): T | null => (Array.isArray(x) ? (x[0] ?? null) : (x ?? null));
type TruckJoin = { plate: string; base_id: string | null } | null;

export type GapsData = {
  gaps: Gap[];
  ignored: Gap[];
  geofences: GapGeofence[];
  duplicates: Duplicate[];
  gone: string[];
  /** false until the GPS sync has stored geofence shapes (distances and the map need them) */
  shapes: boolean;
  since: string;
};

/** Geofences with their shapes; before the shapes migration the shape columns don't exist yet. */
async function geofences(supabase: Supabase): Promise<GapGeofence[]> {
  const full = await supabase
    .from("gps_geofences")
    .select("wialon_id, name, site_type, type_locked, shape, lat, lon, radius_m, points")
    .order("wialon_id");
  const rows = (full.error
    ? (await supabase.from("gps_geofences").select("wialon_id, name, site_type, type_locked").order("wialon_id")).data ?? []
    : full.data ?? []) as Record<string, unknown>[];
  return rows.map((g) => ({
    wialon_id: Number(g.wialon_id),
    name: String(g.name).trim(),
    type: String(g.site_type),
    locked: Boolean(g.type_locked),
    shape: (g.shape as GapGeofence["shape"]) ?? null,
    lat: g.lat == null ? null : Number(g.lat),
    lon: g.lon == null ? null : Number(g.lon),
    radius_m: g.radius_m == null ? null : Number(g.radius_m),
    points: Array.isArray(g.points) ? (g.points as [number, number][]) : null,
  }));
}

export async function gapsData(supabase: Supabase, opts: { days: number; base: string | null; now?: Date }): Promise<GapsData> {
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - opts.days * 86400_000).toISOString();
  const inBase = (t: TruckJoin) => !opts.base || t?.base_id === opts.base;

  const [zones, stops, longStops, ignores, positions, visits] = await Promise.all([
    geofences(supabase),
    all((a, b) =>
      supabase.from("gps_stops").select("truck_id, started_at, ended_at, minutes, geofence_ids, place, lat, lon, trucks(plate, base_id)")
        .gte("started_at", since).not("lat", "is", null).order("started_at").range(a, b)),
    all((a, b) =>
      supabase.from("gps_events").select("truck_id, started_at, ended_at, minutes, place, lat, lon, trucks(plate, base_id)")
        .eq("kind", "long_stop").gte("started_at", since).not("lat", "is", null).order("started_at").range(a, b)),
    supabase.from("gps_gap_ignores").select("id, lat, lon, radius_m, reason, created_at, profiles(full_name)").order("created_at"),
    supabase.from("gps_last_position").select("truck_id, lat, lon, speed, at, trucks(plate, base_id)")
      .gte("at", new Date(now.getTime() - 2 * 3600_000).toISOString()),
    all((a, b) =>
      supabase.from("site_visits").select("truck_id, geofence_id, arrived_at, left_at, ongoing")
        .gte("left_at", since).order("arrived_at").range(a, b)),
  ]);
  // shared rule (stop-visits.ts): a stop at least half inside a visit is in that geofence
  const visitIdx = indexVisits(
    (visits as Record<string, unknown>[]).map((v) => ({ truck_id: String(v.truck_id), geofence_id: Number(v.geofence_id),
      arrived_at: String(v.arrived_at), left_at: String(v.left_at), ongoing: !!v.ongoing })),
    now,
  );

  const toStop = (r: Record<string, unknown>, ids: boolean): GapStop | null => {
    const t = one(r.trucks as TruckJoin | TruckJoin[]);
    if (!inBase(t)) return null;
    return {
      truck_id: String(r.truck_id),
      plate: t?.plate ?? "?",
      started_at: String(r.started_at),
      ended_at: String(r.ended_at),
      minutes: Number(r.minutes),
      lat: Number(r.lat),
      lon: Number(r.lon),
      place: (r.place as string | null) ?? null,
      geofence_ids: stopGeofences(
        { truck_id: String(r.truck_id), started_at: String(r.started_at), ended_at: String(r.ended_at),
          geofence_ids: ids ? ((r.geofence_ids as (number | string)[] | null) ?? []).map(Number) : [] },
        visitIdx,
      ),
    };
  };
  const notNull = <T,>(x: T | null): x is T => x != null;

  const ign: GapIgnore[] = ((ignores.error ? [] : ignores.data) ?? []).map((i) => ({
    id: i.id as string,
    lat: Number(i.lat),
    lon: Number(i.lon),
    radius_m: Number(i.radius_m),
    reason: i.reason as string,
    created_at: i.created_at as string,
    by: one(i.profiles as { full_name: string } | { full_name: string }[] | null)?.full_name ?? null,
  }));
  const pos: GapPosition[] = (positions.data ?? [])
    .map((p) => {
      const t = one(p.trucks as TruckJoin | TruckJoin[]);
      return inBase(t) && p.lat != null && p.lon != null
        ? { truck_id: p.truck_id as string, plate: t?.plate ?? "?", lat: Number(p.lat), lon: Number(p.lon), speed: Number(p.speed ?? 0), at: p.at as string }
        : null;
    })
    .filter(notNull);

  const { gaps, ignored } = findGaps({
    stops: (stops as Record<string, unknown>[]).map((r) => toStop(r, true)).filter(notNull),
    longStops: (longStops as Record<string, unknown>[]).map((r) => toStop(r, false)).filter(notNull),
    geofences: zones,
    ignores: ign,
    positions: pos,
  });

  return {
    gaps,
    ignored,
    geofences: zones,
    duplicates: duplicates(zones),
    gone: goneFromWialon(zones),
    shapes: zones.some((z) => z.shape),
    since,
  };
}
