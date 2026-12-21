import type { createClient } from "@/lib/supabase/server";
import { addDays, matchEthos, type MatchResult, type MLine } from "./ethos-matching";

// Read-only loader for the Ethos matching preview. Reads as the signed-in user (RLS applies); writes nothing.
type Supabase = Awaited<ReturnType<typeof createClient>>;
type Page<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;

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

type Place = { name: string | null; place_geofences: { wialon_geofence_id: number }[] | null };
/** A place's site for GPS support (place_geofences; the lowest id when a place has several). */
const siteOf = (p: Place | null) => {
  const ids = (p?.place_geofences ?? []).map((g) => Number(g.wialon_geofence_id)).sort((a, b) => a - b);
  return ids[0] ?? null;
};
type LineRow = {
  id: string; job_id: string; date: string; slot: string | null; base_id: string | null; truck_id: string; job_file: string | null;
  allocation_jobs: {
    to: Place | Place[] | null; from: Place | Place[] | null; clients: { name: string } | { name: string }[] | null;
    statuses: { name: string } | { name: string }[] | null; job_types: { name: string; is_shunting: boolean } | { name: string; is_shunting: boolean }[] | null;
  } | null;
};

/** Everything the preview needs for Nairobi dates from..to (lines from 2 days earlier, so a record can reach back). */
export async function ethosMatchingData(supabase: Supabase, from: string, to: string, now = new Date()): Promise<MatchResult> {
  const linesFrom = addDays(from, -3);
  const [trucks, lines, notes, trips, slips, visits] = await Promise.all([
    all((a, b) => supabase.from("trucks").select("id, plate, base_id, wialon_unit_id").order("plate").range(a, b)),
    all<LineRow>((a, b) =>
      supabase.from("allocation_trucks")
        .select("id, job_id, date, slot, base_id, truck_id, job_file, allocation_jobs(to:places!allocation_jobs_to_place_id_fkey(name, place_geofences(wialon_geofence_id)), from:places!allocation_jobs_from_place_id_fkey(name, place_geofences(wialon_geofence_id)), clients(name), statuses(name), job_types(name, is_shunting))")
        .eq("status", "active").gte("date", linesFrom).lte("date", to).order("id").range(a, b) as unknown as Page<LineRow>),
    all((a, b) =>
      supabase.from("ethos_delivery_notes")
        .select("name, docstatus, status, so_name, plate, truck_id, customer_name, consignee, posting_date, slips, is_return, per_billed")
        .gte("posting_date", from).lte("posting_date", to).order("name").range(a, b)),
    all((a, b) =>
      supabase.from("ethos_delivery_trips")
        .select("name, docstatus, status, so_name, dn_name, plate, truck_id, departure_time, slips")
        .gte("departure_time", `${from}T00:00:00+03:00`).lt("departure_time", `${addDays(to, 1)}T00:00:00+03:00`).order("name").range(a, b)),
    all((a, b) =>
      supabase.from("trip_lines").select("truck_id, date, dn_or_gate_pass, allocation_truck_id")
        .not("dn_or_gate_pass", "is", null).gte("date", linesFrom).lte("date", addDays(to, 3)).order("id").range(a, b)),
    all((a, b) =>
      supabase.from("site_visits").select("truck_id, geofence_id, geofence_name, site_type, arrived_at, left_at, ongoing")
        .gte("left_at", `${linesFrom}T00:00:00+03:00`).lt("arrived_at", `${addDays(to, 2)}T00:00:00+03:00`).order("arrived_at").range(a, b)),
  ]);
  const mLines: MLine[] = lines.map((l) => {
    const j = l.allocation_jobs;
    const jt = one(j?.job_types);
    const f = one(j?.from), t = one(j?.to);
    return {
      id: l.id, truck_id: l.truck_id, date: l.date, job_id: l.job_id, base_id: l.base_id, slot: l.slot, job_file: l.job_file,
      cancelled: one(j?.statuses)?.name === "Cancelled", job_type: jt?.name ?? null, shunting: !!jt?.is_shunting, client: one(j?.clients)?.name ?? null,
      from: f?.name ?? null, to: t?.name ?? null, from_geo: siteOf(f), to_geo: siteOf(t),
    };
  });
  return matchEthos({
    from, to, now,
    trucks: trucks as never, lines: mLines, notes: notes as never, trips: trips as never,
    slips: slips as never, visits: visits as never,
  });
}
