// One rule for every page that uses GPS stops (Control long stops, Geofence gaps, Job control "job started"):
// a stop is inside a geofence when the truck was visiting it (site_visits) for at least half of the stop,
// or when the stop was recorded in it (gps_stops.geofence_ids). Display only: no GPS data is changed.
//
// Why: a 2-hour long stop is judged "outside every geofence" against the visits of a single GPS sync run, and a
// 30-minute stop's geofences come from the same run. A visit that a later run fills in is never applied to them,
// so a stop at Roofings UG could still show as "outside".

/** At least this share of the stop inside a visit counts as inside. */
export const INSIDE_SHARE = 0.5;
/**
 * An "ongoing" visit lasts until now only when the truck was last seen there this recently. Some visits stay
 * flagged ongoing for days after the truck left (seen on production, 17/12); those end when it was last seen.
 */
export const ONGOING_FRESH_HOURS = 3;

export type VisitSpan = {
  truck_id: string;
  geofence_id: number | null;
  arrived_at: string;
  /** Last seen inside. null, or ongoing and seen in the last ONGOING_FRESH_HOURS = still there (now). */
  left_at: string | null;
  ongoing?: boolean;
};

export type StopSpan = { truck_id: string; started_at: string; ended_at: string; geofence_ids?: number[] | null };

export type VisitIndex = { byTruck: Map<string, { id: number; from: number; to: number }[]>; now: number };

export function indexVisits(visits: VisitSpan[], now: Date | number = Date.now()): VisitIndex {
  const n = typeof now === "number" ? now : now.getTime();
  const byTruck = new Map<string, { id: number; from: number; to: number }[]>();
  for (const v of visits) {
    if (v.geofence_id == null) continue;
    const from = Date.parse(v.arrived_at);
    const seen = v.left_at ? Date.parse(v.left_at) : NaN;
    const to = !v.left_at || (v.ongoing && n - seen <= ONGOING_FRESH_HOURS * 3600_000) ? n : seen;
    if (!Number.isFinite(from) || !Number.isFinite(to)) continue;
    const list = byTruck.get(v.truck_id) ?? [];
    list.push({ id: Number(v.geofence_id), from, to });
    byTruck.set(v.truck_id, list);
  }
  return { byTruck, now: n };
}

/** The geofences a stop was in: those it was recorded in, plus those the truck was visiting for at least half of it. */
export function stopGeofences(stop: StopSpan, idx: VisitIndex): number[] {
  const out = new Set((stop.geofence_ids ?? []).map(Number));
  const from = Date.parse(stop.started_at);
  const to = Math.min(Date.parse(stop.ended_at), idx.now);
  const length = to - from;
  if (length > 0) {
    const covered = new Map<number, number>();
    for (const v of idx.byTruck.get(stop.truck_id) ?? []) {
      const overlap = Math.min(to, v.to) - Math.max(from, v.from);
      if (overlap > 0) covered.set(v.id, (covered.get(v.id) ?? 0) + overlap);
    }
    for (const [id, ms] of covered) if (ms >= length * INSIDE_SHARE) out.add(id);
  }
  return [...out];
}

/** The stop with its geofences filled in by the shared rule. */
export function withGeofences<T extends StopSpan>(stop: T, idx: VisitIndex): T & { geofence_ids: number[] } {
  return { ...stop, geofence_ids: stopGeofences(stop, idx) };
}
