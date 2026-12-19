// Server-side GPS queries for the Control page, the Dashboard and the client statement.
import type { createClient } from "./supabase/server";
import { addDays } from "./dates";
import { indexVisits, stopGeofences } from "./stop-visits";
import { isVisitStatus, type VisitStatus } from "./sites";
import {
  ALLOCATED_MIN_KM,
  LONG_VISIT_HOURS,
  SILENT_HOURS,
  SPEED_LIMIT,
  SPEED_SERIOUS,
  UNALLOCATED_MAX_KM,
  nairobiHour,
  shiftWindow,
} from "./gps";

type Supabase = Awaited<ReturnType<typeof createClient>>;

export const DEFAULT_FREE_HOURS = 3;

export type ControlTruck = { truck_id: string; plate: string; base_id: string | null };
export type WaitingRow = {
  id: string;
  plate: string;
  base_id: string | null;
  site: string;
  client: string | null;
  arrived_at: string;
  left_at: string;
  hours: number;
  free_hours: number;
  over: number;
  ongoing: boolean;
  /** whose visit it was (Stage 1B); only job, site, confirmed and not_linked visits at a gate count for waiting */
  status: VisitStatus;
  /** "queue" = the queue outside the client's gate: shown apart, never charged */
  role: "site" | "queue";
  /** the smaller site the truck was inside at the same time, if any */
  insideSite: string | null;
  jobFiles: string[];
  truck_id: string;
  geofence_id: number;
  arrived_date: string;
};

export type ControlData = {
  moved: (ControlTruck & { km: number })[];
  idle: (ControlTruck & { km: number })[];
  silent: (ControlTruck & { at: string | null; place: string | null; hours: number | null })[];
  speeding: (ControlTruck & { over80: number; over100: number; top: number; place: string | null; at: string })[];
  stops: (ControlTruck & { started_at: string; ended_at: string; hours: number; place: string | null; lat: number | null; lon: number | null })[];
  longVisits: WaitingRow[];
  waiting: WaitingRow[];
  synced: { at: string; ok: boolean; error?: string } | null;
};

const one = <T,>(x: T | T[] | null | undefined): T | null => (Array.isArray(x) ? (x[0] ?? null) : (x ?? null));

/**
 * Customer visits that arrived in [from, to] (dates, Nairobi), each charged to at most one client
 * (client_site_visits decides: the truck's job, the site's only client or a person's choice).
 * Hours over the free time only for visits that count for waiting.
 */
export async function waitingRows(
  supabase: Supabase,
  opts: { from: string; to: string; base?: string | null; clientId?: string | null; onlyOver?: boolean },
): Promise<WaitingRow[]> {
  let q = supabase
    .from("client_site_visits")
    .select("id, truck_id, plate, base_id, geofence_id, geofence_name, client_id, client_name, free_hours, arrived_at, left_at, hours, ongoing, arrived_date, status, site_role, inside_site, job_files, counts_waiting")
    .eq("site_type", "customer")
    .gte("arrived_date", opts.from)
    .lte("arrived_date", opts.to)
    .order("arrived_at");
  if (opts.base) q = q.eq("base_id", opts.base);
  if (opts.clientId) q = q.eq("client_id", opts.clientId);
  const { data } = await q;
  const rows = (data ?? []).map((v) => {
    const free = v.free_hours == null ? DEFAULT_FREE_HOURS : Number(v.free_hours);
    const hours = Number(v.hours);
    const counts = v.counts_waiting !== false;
    return {
      id: v.id as string,
      plate: v.plate as string,
      base_id: v.base_id as string | null,
      site: v.geofence_name as string,
      client: (v.client_name as string | null) ?? null,
      arrived_at: v.arrived_at as string,
      left_at: v.left_at as string,
      hours,
      free_hours: free,
      over: counts ? Math.max(0, Math.round((hours - free) * 100) / 100) : 0,
      ongoing: !!v.ongoing,
      status: isVisitStatus(v.status) ? v.status : "not_linked",
      role: v.site_role === "queue" ? ("queue" as const) : ("site" as const),
      insideSite: (v.inside_site as string | null) ?? null,
      jobFiles: (v.job_files as string[] | null) ?? [],
      truck_id: v.truck_id as string,
      geofence_id: Number(v.geofence_id),
      arrived_date: v.arrived_date as string,
    };
  });
  return opts.onlyOver ? rows.filter((r) => r.over > 0) : rows;
}

/** Everything the Control page checks for one day and base (null = all bases). */
export async function controlData(supabase: Supabase, opts: { date: string; today: string; base: string | null; now?: Date }): Promise<ControlData> {
  const now = opts.now ?? new Date();
  const { date, today, base } = opts;
  const day = shiftWindow(date, "Day");

  const [trucksQ, dailyQ, allocQ, posQ, eventsQ, syncQ] = await Promise.all([
    supabase.from("trucks").select("id, plate, base_id, wialon_unit_id").eq("active", true).is("merged_into_id", null).order("plate"),
    supabase.from("gps_daily").select("truck_id, km").eq("date", date),
    supabase.from("allocation_trucks").select("truck_id, allocation_jobs(statuses(name))").eq("date", date).eq("status", "active"),
    supabase.from("gps_last_position").select("truck_id, at, place"),
    supabase
      .from("gps_events")
      .select("truck_id, kind, started_at, ended_at, minutes, max_speed, place, lat, lon")
      .gte("started_at", day.from)
      .lt("started_at", day.to)
      .order("started_at"),
    supabase.from("gps_sync_log").select("at, ok, detail").neq("mode", "positions").order("at", { ascending: false }).limit(1).maybeSingle(),
  ]);

  const trucks = (trucksQ.data ?? []).filter((t) => t.wialon_unit_id && (!base || t.base_id === base));
  const byId = new Map(trucks.map((t) => [t.id, { truck_id: t.id, plate: t.plate as string, base_id: t.base_id as string | null }]));
  const km = new Map((dailyQ.data ?? []).map((d) => [d.truck_id as string, Number(d.km)]));
  const allocated = new Set(
    (allocQ.data ?? [])
      .filter((r) => one(one(r.allocation_jobs as unknown as { statuses: unknown })?.statuses as { name: string } | null)?.name !== "Cancelled")
      .map((r) => r.truck_id as string),
  );

  const moved = [...byId.values()]
    .filter((t) => !allocated.has(t.truck_id) && (km.get(t.truck_id) ?? 0) > UNALLOCATED_MAX_KM)
    .map((t) => ({ ...t, km: km.get(t.truck_id)! }))
    .sort((a, b) => b.km - a.km);
  const checkIdle = date < today || (date === today && nairobiHour(now) >= 12);
  const idle = checkIdle
    ? [...byId.values()]
        .filter((t) => allocated.has(t.truck_id) && km.has(t.truck_id) && km.get(t.truck_id)! < ALLOCATED_MIN_KM)
        .map((t) => ({ ...t, km: km.get(t.truck_id)! }))
    : [];

  // tracker silent: no position for 6 hours before the end of the day (or now)
  const ref = Math.min(now.getTime(), Date.parse(day.to));
  const pos = new Map((posQ.data ?? []).map((p) => [p.truck_id as string, p]));
  const silent = date > today
    ? []
    : [...byId.values()]
        .map((t) => {
          const p = pos.get(t.truck_id);
          const hours = p ? (ref - Date.parse(p.at)) / 3600000 : null;
          return { ...t, at: (p?.at as string) ?? null, place: (p?.place as string | null) ?? null, hours: hours == null ? null : Math.max(0, hours) };
        })
        .filter((t) => t.hours == null || t.hours > SILENT_HOURS)
        .sort((a, b) => (b.hours ?? 1e9) - (a.hours ?? 1e9));

  const events = (eventsQ.data ?? []).filter((e) => byId.has(e.truck_id));
  const speedMap = new Map<string, ControlData["speeding"][number]>();
  for (const e of events.filter((e) => e.kind === "speeding" && (e.max_speed ?? 0) > SPEED_LIMIT)) {
    const t = byId.get(e.truck_id)!;
    const s = speedMap.get(e.truck_id) ?? { ...t, over80: 0, over100: 0, top: 0, place: null, at: e.started_at };
    s.over80 += 1;
    if ((e.max_speed ?? 0) > SPEED_SERIOUS) s.over100 += 1;
    if ((e.max_speed ?? 0) > s.top) Object.assign(s, { top: e.max_speed ?? 0, place: e.place, at: e.started_at });
    speedMap.set(e.truck_id, s);
  }
  const speeding = [...speedMap.values()].sort((a, b) => b.over100 - a.over100 || b.top - a.top);
  // shared rule (stop-visits.ts): a long stop at least half inside a site visit is not "outside every geofence"
  // visits of the trucks with long stops, around the day (a stop can run past midnight)
  const stopTrucks = [...new Set(events.filter((e) => e.kind === "long_stop").map((e) => e.truck_id as string))];
  const visitsQ = stopTrucks.length
    ? await supabase.from("site_visits").select("truck_id, geofence_id, arrived_at, left_at, ongoing")
        .in("truck_id", stopTrucks).gte("left_at", day.from).lt("arrived_at", new Date(Date.parse(day.to) + 2 * 86400_000).toISOString())
        .order("arrived_at").limit(1000)
    : { data: [] };
  const visitIdx = indexVisits(
    (visitsQ.data ?? []).map((v) => ({ truck_id: v.truck_id as string, geofence_id: Number(v.geofence_id), arrived_at: v.arrived_at as string,
      left_at: v.left_at as string, ongoing: !!v.ongoing })),
    now,
  );
  const stops = events
    .filter((e) => e.kind === "long_stop")
    .filter((e) => !stopGeofences({ truck_id: e.truck_id as string, started_at: e.started_at as string, ended_at: e.ended_at as string }, visitIdx).length)
    .map((e) => ({
      ...byId.get(e.truck_id)!,
      started_at: e.started_at as string,
      ended_at: e.ended_at as string,
      hours: Number(e.minutes) / 60,
      place: e.place as string | null,
      lat: e.lat as number | null,
      lon: e.lon as number | null,
    }))
    .sort((a, b) => b.hours - a.hours);

  const visits = await waitingRows(supabase, { from: date, to: date, base });
  const longVisits = visits.filter((v) => v.hours > LONG_VISIT_HOURS).sort((a, b) => b.hours - a.hours);
  const waiting = visits.filter((v) => v.over > 0).sort((a, b) => b.over - a.over);

  const s = syncQ.data;
  return {
    moved,
    idle,
    silent,
    speeding,
    stops,
    longVisits,
    waiting,
    synced: s ? { at: s.at, ok: s.ok, error: (s.detail as { error?: string } | null)?.error } : null,
  };
}

/** First and last day of a month "YYYY-MM". */
export function monthRange(month: string): { from: string; to: string } {
  const from = `${month}-01`;
  const [y, m] = month.split("-").map(Number);
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  return { from, to: addDays(next, -1) };
}
