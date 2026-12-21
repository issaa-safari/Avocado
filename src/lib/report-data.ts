import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AllocationReport, ProgressLine, ShiftReport, ShiftTruckRow, TripLineRow } from "./reports";
import { siteTimeText, stepLabel, toProgress, type TruckProgress } from "./progress";
import { effectiveSlot, shiftName, summaryText, type ReportShift, type Slot, type UnitType } from "./shift";
import { roadDuring } from "./road";
import { formatDate } from "./dates";
import { nilReasonLabel } from "./allocation-changes";

// Loads report data with the logged-in user's client, so RLS decides what they may see.

type Names = Map<string, string>;

async function names(sb: SupabaseClient, table: string, col = "name"): Promise<Names> {
  const { data, error } = await sb.from(table).select(`id, ${col}`);
  if (error) throw new Error(error.message);
  return new Map((data as unknown as Record<string, string>[]).map((r) => [r.id, r[col]]));
}

async function lookups(sb: SupabaseClient) {
  const [clients, places, jobTypes, cargo, statuses, trucks, trailers, drivers] = await Promise.all([
    names(sb, "clients"),
    names(sb, "places"),
    names(sb, "job_types"),
    names(sb, "cargo_types"),
    names(sb, "statuses"),
    names(sb, "trucks", "plate"),
    names(sb, "trailers", "plate"),
    names(sb, "drivers", "full_name"),
  ]);
  return { clients, places, jobTypes, cargo, statuses, trucks, trailers, drivers };
}

const get = (m: Names, id: string | null | undefined) => (id ? (m.get(id) ?? null) : null);

type JobRow = {
  id: string;
  job_type_id: string | null;
  status_id: string | null;
  client_id: string | null;
  vessel: string | null;
  cargo_type_id: string | null;
  from_place_id: string | null;
  to_place_id: string | null;
  note: string | null;
  slot: Slot;
  created_at: string;
};
type LineRow = {
  id: string;
  job_id: string;
  truck_id: string;
  trailer_id: string | null;
  driver_id: string | null;
  remarks: string | null;
  truck_status_id: string | null;
  created_at: string;
};

/** Every allocation of the day (whole day and each shift's); pick one with `slot`. */
async function dayAllocation(sb: SupabaseClient, date: string, base: string) {
  const [jobs, lines] = await Promise.all([
    sb
      .from("allocation_jobs")
      .select("id, job_type_id, status_id, client_id, vessel, cargo_type_id, from_place_id, to_place_id, note, slot, created_at")
      .eq("date", date)
      .eq("base_id", base)
      .order("created_at"),
    sb
      .from("allocation_trucks")
      .select("id, job_id, truck_id, trailer_id, driver_id, remarks, truck_status_id, created_at")
      .eq("date", date)
      .eq("base_id", base)
      .eq("status", "active")
      .order("created_at"),
  ]);
  if (jobs.error) throw new Error(jobs.error.message);
  if (lines.error) throw new Error(lines.error.message);
  return { jobs: jobs.data as JobRow[], lines: lines.data as LineRow[] };
}

type Meta = { date: string; base: { id: string; name: string }; generatedBy: string };

/** `slot`: a shift's allocation ("2nd"), or the whole day's ("day", the default). */
/** Stage 2B: steps and time at the client (empty if it can't be read: the report still works). */
async function progressOf(sb: SupabaseClient, date: string, base: string): Promise<TruckProgress[]> {
  const { data, error } = await sb.rpc("truck_progress", { p_date: date, p_base: base });
  return error ? [] : toProgress(data as Record<string, unknown>[] | null);
}
const progressLineOf = (p: TruckProgress): ProgressLine => ({
  plate: p.plate,
  client: p.client,
  step: [stepLabel(p.step), p.problem].filter(Boolean).join(", "),
  atClient: siteTimeText(p),
  from: p.still_out ? p.line_date : null,
});

export async function loadAllocationReport(sb: SupabaseClient, meta: Meta & { slot?: Slot }): Promise<AllocationReport> {
  const slot = meta.slot ?? "day";
  const [L, day, fleet, busy, progress] = await Promise.all([
    lookups(sb),
    dayAllocation(sb, meta.date, meta.base.id),
    sb.from("trucks").select("id, plate").eq("base_id", meta.base.id).eq("active", true).is("merged_into_id", null).order("plate"),
    // trucks on another base's list that day (a truck can work for another base), or on this list
    sb.from("allocation_trucks").select("truck_id, base_id, slot").eq("date", meta.date).eq("status", "active"),
    progressOf(sb, meta.date, meta.base.id),
  ]);
  const byLine = new Map(progress.filter((p) => !p.still_out).map((p) => [p.line_id, p]));
  const cancelled = [...L.statuses].find(([, n]) => n === "Cancelled")?.[0];
  const jobs = day.jobs
    .filter((j) => j.status_id !== cancelled && j.slot === slot)
    .map((j) => ({
      client: get(L.clients, j.client_id),
      jobType: get(L.jobTypes, j.job_type_id),
      status: get(L.statuses, j.status_id),
      vessel: j.vessel,
      cargo: get(L.cargo, j.cargo_type_id),
      from: get(L.places, j.from_place_id),
      to: get(L.places, j.to_place_id),
      note: j.note,
      trucks: day.lines
        .filter((l) => l.job_id === j.id)
        .map((l) => ({
          plate: get(L.trucks, l.truck_id) ?? "?",
          trailer: get(L.trailers, l.trailer_id),
          driver: get(L.drivers, l.driver_id),
          remarks: l.remarks,
          // the truck's own status, when it isn't the job's
          status: l.truck_status_id && l.truck_status_id !== j.status_id ? get(L.statuses, l.truck_status_id) : null,
          atClient: byLine.has(l.id) ? siteTimeText(byLine.get(l.id)!) : null,
        })),
    }));
  const allocated = new Set(
    (busy.data ?? []).filter((r) => r.base_id !== meta.base.id || r.slot === slot).map((r) => r.truck_id),
  );
  return {
    date: meta.date,
    base: meta.base,
    generatedBy: meta.generatedBy,
    shift: slot === "day" ? null : slot,
    kind: "allocation",
    generatedAt: new Date().toISOString(),
    jobs,
    notAllocated: (fleet.data ?? []).filter((t) => !allocated.has(t.id)).map((t) => t.plate),
    stillOut: progress.filter((p) => p.still_out).map(progressLineOf),
  };
}

export async function loadShiftReport(sb: SupabaseClient, meta: Meta & { shift: string }): Promise<ShiftReport> {
  const [L, day, trips, roadRows, progress] = await Promise.all([
    lookups(sb),
    dayAllocation(sb, meta.date, meta.base.id),
    sb
      .from("trip_lines")
      .select(
        "truck_id, trips, units, unit_type, container_no, dn_or_gate_pass, weight_t, remarks, nil_reason, created_at, on_road, road_trips, road_units, started_date, started_shift, arrived_at",
      )
      .eq("date", meta.date)
      .eq("base_id", meta.base.id)
      .eq("shift", meta.shift)
      .order("created_at"),
    roadDuring(sb, meta.base.id, meta.date, meta.shift),
    progressOf(sb, meta.date, meta.base.id),
  ]);
  if (trips.error) throw new Error(trips.error.message);
  const byTruck = new Map<string, TripLineRow[]>();
  for (const t of trips.data ?? []) {
    const list = byTruck.get(t.truck_id) ?? [];
    list.push({
      trips: t.trips,
      units: t.units == null ? null : Number(t.units),
      unitType: t.unit_type as UnitType | null,
      dn: t.dn_or_gate_pass,
      container: t.container_no,
      weight: t.weight_t == null ? null : Number(t.weight_t),
      // NIL: why the truck didn't work comes first ("Breakdown – gearbox")
      remarks:
        [
          t.on_road ? `On the road: ${summaryText(t.road_trips ?? 0, t.road_units == null ? null : Number(t.road_units), t.unit_type as UnitType | null)}, counts when it arrives` : null,
          t.arrived_at && t.started_date ? `Arrived, left ${formatDate(t.started_date)} ${shiftName(t.started_shift).toLowerCase()}` : null,
          nilReasonLabel(t.nil_reason),
          t.remarks,
        ]
          .filter(Boolean)
          .join(" – ") || null,
      onRoad: !!t.on_road,
    });
    byTruck.set(t.truck_id, list);
  }
  // still on the road from an earlier shift
  for (const r of roadRows) {
    const list = byTruck.get(r.truck_id) ?? [];
    list.push({
      trips: 0,
      units: null,
      unitType: r.unit_type,
      dn: r.dn_or_gate_pass,
      container: r.container_no,
      weight: null,
      remarks: `On the road since ${formatDate(r.started_date)} ${shiftName(r.started_shift).toLowerCase()}${r.arrived_in ? `, arrived ${r.arrived_in}` : ""}`,
      onRoad: true,
    });
    byTruck.set(r.truck_id, list);
  }

  const cancelled = [...L.statuses].find(([, n]) => n === "Cancelled")?.[0];
  // The allocation this shift works to: its own, else the whole day's, else the latest earlier shift's.
  const live = day.jobs.filter((j) => j.status_id !== cancelled);
  const slot = effectiveSlot(
    live.map((j) => j.slot),
    meta.shift as ReportShift,
  );
  // Shift reports are for shunting: transport, yard and standby trucks are left out
  // (unless a line was reported for them anyway).
  const { data: types, error: te } = await sb.from("job_types").select("id").eq("is_shunting", true);
  if (te) throw new Error(te.message);
  const shunting = new Set((types ?? []).map((t) => t.id as string));
  // the whole-day report (bases without shifts) lists every allocated truck
  const everyTruck = meta.shift === "Day";
  const onList = new Set<string>();
  const groups = live
    .filter((j) => j.slot === slot)
    .map((j) => {
      const from = get(L.places, j.from_place_id);
      const to = get(L.places, j.to_place_id);
      const trucks: ShiftTruckRow[] = day.lines
        .filter((l) => l.job_id === j.id && (everyTruck || shunting.has(j.job_type_id ?? "") || byTruck.has(l.truck_id)))
        .map((l) => {
          onList.add(l.truck_id);
          return { plate: get(L.trucks, l.truck_id) ?? "?", driver: get(L.drivers, l.driver_id), lines: byTruck.get(l.truck_id) ?? [] };
        });
      const client = get(L.clients, j.client_id);
      return {
        title: [client ?? get(L.jobTypes, j.job_type_id) ?? "Job", j.vessel].filter(Boolean).join(" · "),
        route: from || to ? `${from ?? "?"} → ${to ?? "?"}` : null,
        jobType: client ? get(L.jobTypes, j.job_type_id) : null,
        trucks,
      };
    })
    .filter((g) => g.trucks.length);

  const others: ShiftTruckRow[] = [...byTruck.entries()]
    .filter(([id]) => !onList.has(id))
    .map(([id, lines]) => ({ plate: get(L.trucks, id) ?? "?", driver: null, lines }))
    .sort((a, b) => a.plate.localeCompare(b.plate));

  // delivery trucks (not shunting) and trucks still out
  const jobType = new Map(day.jobs.map((j) => [j.id, j.job_type_id]));
  const prog = progress.filter((p) => p.still_out || !shunting.has(jobType.get(p.job_id) ?? "")).map(progressLineOf);

  return { ...meta, kind: "shift", generatedAt: new Date().toISOString(), groups, others, progress: prog };
}
