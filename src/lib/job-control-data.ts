// Server-side loader for Job Control (the /jobs page and the home count). Only for job_control.
import type { createClient } from "./supabase/server";
import { waitingRows } from "./gps-data";
import { JOB_CONTROL } from "./job-control-settings";
import { indexVisits, stopGeofences } from "./stop-visits";
import {
  departures,
  jobControl,
  kmKey,
  nbDate,
  shiftDate,
  type JcInput,
  type JcLine,
  type JcNote,
  type JcResult,
} from "./job-control";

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

type NoteRow = {
  name: string; truck_id: string | null; plate: string | null; so_name: string | null; posting_date: string; status: string | null;
  docstatus: number; is_return: boolean; per_billed: number | null; slips: string[]; customer_name: string | null;
};
const NOTE_COLS = "name, truck_id, plate, so_name, posting_date, status, docstatus, is_return, per_billed, slips, customer_name";
const toNote = (n: NoteRow): JcNote => ({ ...n, per_billed: n.per_billed == null ? null : Number(n.per_billed) });

export type JobControlData = JcResult & {
  synced: { at: string; ok: boolean; error?: string } | null;
  /** Sales orders Ethos would not give us: still retrying, and deleted in Ethos (404). */
  ethosFailing: { retry: number; notFound: number };
  now: string;
};

export async function jobControlData(supabase: Supabase, now = new Date()): Promise<JobControlData> {
  const s = JOB_CONTROL;
  const today = nbDate(now.getTime());
  const since = new Date(now.getTime() - s.lookbackDays * 86400_000).toISOString();
  const fileFrom = shiftDate(today, -(s.activeFileDays + 5));

  const [trucks, geofences, visits, stops, lines, notes, unbilled, orders, daily, trips, sync, failing] = await Promise.all([
    all((a, b) => supabase.from("trucks").select("id, plate, base_id, wialon_unit_id").eq("active", true).is("merged_into_id", null).order("plate").range(a, b)),
    all((a, b) => supabase.from("gps_geofences").select("wialon_id, name, site_type").order("wialon_id").range(a, b)),
    all((a, b) =>
      supabase.from("site_visits").select("truck_id, geofence_id, geofence_name, site_type, arrived_at, left_at, ongoing")
        .gte("left_at", since).order("arrived_at").range(a, b)),
    all((a, b) =>
      supabase.from("gps_stops").select("truck_id, started_at, ended_at, minutes, geofence_ids, place").gte("started_at", since).order("started_at").range(a, b)),
    all((a, b) =>
      supabase.from("allocation_trucks")
        .select("id, job_id, truck_id, date, slot, base_id, job_file, allocation_jobs(client_id, to_place_id, clients(name), to:places!allocation_jobs_to_place_id_fkey(name), from:places!allocation_jobs_from_place_id_fkey(place_geofences(wialon_geofence_id)), statuses(name))")
        .eq("status", "active").gte("date", fileFrom).order("date").range(a, b)),
    all<NoteRow>((a, b) => supabase.from("ethos_delivery_notes").select(NOTE_COLS).gte("posting_date", fileFrom).order("name").range(a, b)),
    all<NoteRow>((a, b) =>
      supabase.from("ethos_delivery_notes").select(NOTE_COLS).eq("docstatus", 1).eq("is_return", false).lt("per_billed", 100)
        .lte("posting_date", shiftDate(today, -s.unbilledAfterDays)).order("name").range(a, b)),
    all((a, b) =>
      supabase.from("ethos_sales_orders")
        .select("name, status, docstatus, customer_name, consignee, bl_number, job_location, created_at, ethos_so_items(qty, uom, delivered_qty)")
        .eq("docstatus", 1).not("status", "in", "(Completed,Closed,Cancelled)").order("name").range(a, b)),
    supabase.from("gps_daily").select("truck_id, date, km").gte("date", shiftDate(today, -1)),
    all((a, b) =>
      supabase.from("trip_lines").select("id, truck_id, date, shift, dn_or_gate_pass, trucks(plate)")
        .gte("date", shiftDate(today, -s.lookbackDays)).not("dn_or_gate_pass", "is", null).order("date").range(a, b)),
    supabase.from("ethos_sync_log").select("at, ok, detail").order("at", { ascending: false }).limit(1).maybeSingle(),
    all((a, b) => supabase.from("ethos_retry").select("state").order("name").range(a, b)),
  ]);

  const jcLines: JcLine[] = lines
    .map((l) => {
      const j = one(l.allocation_jobs as unknown as Record<string, unknown> | null) as Record<string, unknown> | null;
      if (one(j?.statuses as { name: string } | null)?.name === "Cancelled") return null;
      return {
        id: l.id as string,
        job_id: l.job_id as string,
        truck_id: l.truck_id as string,
        date: l.date as string,
        slot: (l.slot as string | null) ?? null,
        job_file: (l.job_file as string | null) ?? null,
        client_id: (j?.client_id as string | null) ?? null,
        client: one(j?.clients as { name: string } | null)?.name ?? null,
        to_place_id: (j?.to_place_id as string | null) ?? null,
        to_place: one(j?.to as { name: string } | null)?.name ?? null,
        base_id: (l.base_id as string | null) ?? null,
        from_geofence_ids: (one(j?.from as { place_geofences: { wialon_geofence_id: number }[] | null } | null)?.place_geofences ?? [])
          .map((g) => Number(g.wialon_geofence_id)),
      };
    })
    .filter((l): l is JcLine => !!l);

  const jcVisits = visits.map((v) => ({
    truck_id: v.truck_id as string,
    geofence_id: v.geofence_id == null ? null : Number(v.geofence_id),
    name: v.geofence_name as string,
    type: v.site_type as string,
    arrived_at: v.arrived_at as string,
    left_at: v.left_at as string,
    ongoing: !!v.ongoing,
  }));

  const visitIdx = indexVisits(jcVisits.map((v) => ({ ...v, left_at: v.left_at ?? null })), now);

  // when each truck passed startKm after each yard departure
  const deps = departures(jcVisits);
  const kmReached = new Map<string, string>();
  for (let i = 0; i < deps.length; i += 500) {
    const { data } = await supabase.rpc("gps_km_reached", { p_items: deps.slice(i, i + 500), p_km: s.startKm });
    for (const r of (data ?? []) as { truck_id: string; after: string; reached_at: string | null }[]) {
      if (r.reached_at) kmReached.set(kmKey(r.truck_id, new Date(r.after).toISOString()), r.reached_at);
    }
  }

  const waiting = await waitingRows(supabase, { from: shiftDate(today, -1), to: today, onlyOver: true });

  const input: JcInput = {
    now,
    trucks: trucks.map((t) => ({ id: t.id as string, plate: t.plate as string, base_id: t.base_id as string | null, gps: !!t.wialon_unit_id })),
    geofences: geofences.map((g) => ({ wialon_id: Number(g.wialon_id), name: g.name as string, type: g.site_type as string })),
    visits: jcVisits,
    // shared rule (stop-visits.ts): a stop at least half inside a visit is in that geofence
    stops: stops.map((p) => ({
      truck_id: p.truck_id as string,
      started_at: p.started_at as string,
      ended_at: p.ended_at as string,
      minutes: Number(p.minutes),
      geofence_ids: stopGeofences(
        { truck_id: p.truck_id as string, started_at: p.started_at as string, ended_at: p.ended_at as string,
          geofence_ids: ((p.geofence_ids as (number | string)[] | null) ?? []).map(Number) },
        visitIdx,
      ),
      place: (p.place as string | null) ?? null,
    })),
    lines: jcLines,
    kmReached,
    notes: notes.map(toNote),
    unbilled: unbilled.map(toNote),
    orders: orders.map((o) => ({
      name: o.name as string,
      status: o.status as string | null,
      docstatus: Number(o.docstatus),
      customer_name: o.customer_name as string | null,
      consignee: o.consignee as string | null,
      bl_number: o.bl_number as string | null,
      job_location: o.job_location as string | null,
      created_at: o.created_at as string | null,
      items: ((o.ethos_so_items as { qty: number | null; uom: string | null; delivered_qty: number | null }[] | null) ?? []).map((i) => ({
        qty: i.qty == null ? null : Number(i.qty),
        uom: i.uom,
        delivered_qty: i.delivered_qty == null ? null : Number(i.delivered_qty),
      })),
    })),
    daily: (daily.data ?? []).map((d) => ({ truck_id: d.truck_id as string, date: d.date as string, km: Number(d.km) })),
    tripLines: trips.map((t) => ({
      id: t.id as string,
      truck_id: t.truck_id as string,
      plate: one(t.trucks as unknown as { plate: string } | null)?.plate ?? "?",
      date: t.date as string,
      shift: t.shift as string,
      dn: (t.dn_or_gate_pass as string | null) ?? null,
    })),
    waiting,
  };

  const st = sync.data;
  return {
    ...jobControl(input, s),
    synced: st ? { at: st.at as string, ok: !!st.ok, error: (st.detail as { error?: string } | null)?.error } : null,
    ethosFailing: {
      retry: failing.filter((f) => f.state === "retry").length,
      notFound: failing.filter((f) => f.state === "not_found").length,
    },
    now: now.toISOString(),
  };
}
