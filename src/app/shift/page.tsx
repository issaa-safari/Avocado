import type { Metadata } from "next";
import { toProgress } from "@/lib/progress";
import { AppHeader } from "@/components/app-header";
import { requirePerm } from "@/lib/auth";
import { can, myBases } from "@/lib/permissions";
import { addDays, todayISO } from "@/lib/dates";
import {
  TRIP_LINE_COLUMNS,
  defaultShift,
  effectiveSlot,
  isShift,
  shiftsFor,
  WHOLE_DAY,
  type ReportShift,
  savedLine,
  slotLabel,
  type SavedTripLine,
  type Shift,
  type Slot,
  type UnitType,
} from "@/lib/shift";
import { roadDuring } from "@/lib/road";
import { createClient } from "@/lib/supabase/server";
import { shiftWindow, type GpsVisit } from "@/lib/gps";
import { ShiftForm, type ShiftStatus, type ShiftTruck } from "./shift-form";

export const metadata: Metadata = { title: "Shift report" };

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export default async function ShiftPage({ searchParams }: PageProps<"/shift">) {
  const profile = await requirePerm("shift.enter", "shift.close", "shift.reopen");
  const anyDate = can(profile, "any_date");
  const sp = await searchParams;
  const supabase = await createClient();

  const today = todayISO();
  // Without "Any date", people report today and yesterday (the database enforces the same); nobody reports the future.
  const minDate = anyDate ? undefined : addDays(today, -1);
  const maxDate = today;
  const { data: allBases } = await supabase.from("bases").select("id, name, has_shifts").eq("active", true).order("sort_order");
  // Only the person's own bases. Mombasa (has_shifts) reports 1st / 2nd / 3rd shift for shunting;
  // the other bases one report for the whole day with every allocated truck (the database enforces the same).
  const bases = myBases(profile, allBases ?? []);
  const requested = typeof sp.base === "string" ? sp.base : null;
  const base = bases.find((b) => b.id === requested)?.id ?? bases[0]?.id ?? profile.base_id ?? "mombasa";
  const hasShifts = !!(allBases ?? []).find((b) => b.id === base)?.has_shifts;

  const fallback = hasShifts ? defaultShift() : { date: today, shift: WHOLE_DAY };
  let date = typeof sp.date === "string" && ISO.test(sp.date) ? sp.date : fallback.date;
  if ((minDate && date < minDate) || date > maxDate) date = fallback.date;
  const shift: ReportShift = !hasShifts
    ? WHOLE_DAY
    : isShift(sp.shift)
      ? sp.shift
      : typeof sp.date === "string"
        ? "1st"
        : (fallback.shift as Shift);

  const [allocRows, jobs, lines, trucks, drivers, trailers, clients, places, jobTypes, cargoTypes, cancelled, report, roadRows] = await Promise.all([
    supabase
      .from("allocation_trucks")
      .select("id, job_id, truck_id, driver_id, trailer_id, remarks, slot, created_at")
      .eq("date", date)
      .eq("base_id", base)
      .eq("status", "active")
      .order("created_at"),
    supabase
      .from("allocation_jobs")
      .select("id, client_id, vessel, job_type_id, cargo_type_id, from_place_id, to_place_id, status_id, slot, created_at")
      .eq("date", date)
      .eq("base_id", base),
    supabase.from("trip_lines").select(TRIP_LINE_COLUMNS).eq("date", date).eq("base_id", base).eq("shift", shift).order("created_at"),
    supabase.from("trucks").select("id, plate, base_id, wialon_unit_id").eq("active", true).is("merged_into_id", null).order("plate"),
    supabase.from("drivers").select("id, full_name"),
    supabase.from("trailers").select("id, plate"),
    supabase.from("clients").select("id, name"),
    supabase.from("places").select("id, name"),
    supabase.from("job_types").select("id, name, is_shunting"),
    supabase.from("cargo_types").select("id, name, default_unit_type"),
    supabase.from("statuses").select("id").eq("name", "Cancelled").maybeSingle<{ id: string }>(),
    supabase
      .from("shift_reports")
      .select("closed_at, closed_by_name, reopened_at, reopened_by_name, reopen_reason")
      .eq("date", date)
      .eq("base_id", base)
      .eq("shift", shift)
      .maybeSingle<ShiftStatus>(),
    // Trips on the road during this shift that left earlier (shown with Arrived until they arrive).
    roadDuring(supabase, base, date, shift),
  ]);
  const road = roadRows;

  // GPS: where each truck was during the shift (to check and to suggest arrivals)
  const win = shiftWindow(date, shift);
  const { data: visitRows } = await supabase
    .from("site_visits")
    .select("truck_id, geofence_name, site_type, arrived_at, left_at, ongoing")
    .lt("arrived_at", win.to)
    .gt("left_at", win.from)
    .order("arrived_at");
  const gpsVisits: Record<string, GpsVisit[]> = {};
  for (const v of visitRows ?? []) {
    (gpsVisits[v.truck_id] ??= []).push({ site: v.geofence_name, type: v.site_type, arrived_at: v.arrived_at, left_at: v.left_at, ongoing: v.ongoing });
  }

  const byId = <T extends { id: string }>(rows: T[] | null) => new Map((rows ?? []).map((r) => [r.id, r]));
  const J = byId(jobs.data);
  const K = byId(trucks.data);
  const allTrucks = new Map((trucks.data ?? []).map((t) => [t.id, t]));
  const D = byId(drivers.data);
  const R = byId(trailers.data);
  const C = byId(clients.data);
  const P = byId(places.data);
  const JT = byId(jobTypes.data);
  const CT = byId(cargoTypes.data);

  // The allocation this shift works to: its own, else the whole day's, else the latest earlier shift's.
  const liveJobs = (jobs.data ?? []).filter((j) => j.status_id !== cancelled.data?.id);
  const slot: Slot = effectiveSlot(
    liveJobs.map((j) => j.slot as string),
    shift,
  );
  const ownAllocation = liveJobs.some((j) => j.slot === shift);

  // Mombasa's shift reports are for shunting; the whole-day report elsewhere lists every allocated truck.
  const isShunting = (jobId: string) => {
    if (!hasShifts) return true;
    const t = J.get(jobId)?.job_type_id;
    return !!(t && JT.get(t)?.is_shunting);
  };

  // Rule 9: the list starts with the trucks allocated that day for this base, in job order.
  // Only shunting jobs report shifts: transport, yard and standby trucks are left out.
  const allocated: ShiftTruck[] = (allocRows.data ?? [])
    .filter((a) => a.slot === slot && J.get(a.job_id)?.status_id !== cancelled.data?.id && isShunting(a.job_id))
    .sort((a, b) => {
      const ja = J.get(a.job_id)?.created_at ?? "";
      const jb = J.get(b.job_id)?.created_at ?? "";
      return ja.localeCompare(jb) || a.created_at.localeCompare(b.created_at);
    })
    .map((a) => {
      const j = J.get(a.job_id);
      const from = j?.from_place_id ? P.get(j.from_place_id)?.name : undefined;
      const to = j?.to_place_id ? P.get(j.to_place_id)?.name : undefined;
      const cargo = j?.cargo_type_id ? CT.get(j.cargo_type_id) : undefined;
      return {
        truck_id: a.truck_id,
        plate: K.get(a.truck_id)?.plate ?? allTrucks.get(a.truck_id)?.plate ?? "?",
        allocation_truck_id: a.id,
        driver: a.driver_id ? (D.get(a.driver_id)?.full_name ?? null) : null,
        trailer: a.trailer_id ? (R.get(a.trailer_id)?.plate ?? null) : null,
        client: (j?.client_id && C.get(j.client_id)?.name) || (j?.job_type_id && JT.get(j.job_type_id)?.name) || null,
        vessel: j?.vessel ?? null,
        route: from || to ? `${from ?? "?"} → ${to ?? "?"}` : null,
        cargo: cargo?.name ?? null,
        unit_type: (cargo?.default_unit_type as UnitType | null) ?? null,
        gps: !!allTrucks.get(a.truck_id)?.wialon_unit_id,
      };
    });

  const saved: Record<string, SavedTripLine[]> = {};
  for (const l of lines.data ?? []) {
    (saved[l.truck_id] ??= []).push(savedLine(l));
  }

  // Trucks reported in this shift that aren't on the allocation (flagged).
  const onList = new Set(allocated.map((t) => t.truck_id));
  const others: ShiftTruck[] = [...new Set([...Object.keys(saved), ...road.map((t) => t.truck_id)])]
    .filter((id) => !onList.has(id))
    .map((id) => ({
      truck_id: id,
      plate: K.get(id)?.plate ?? road.find((t) => t.truck_id === id)?.plate ?? "?",
      allocation_truck_id: null,
      driver: null,
      trailer: null,
      client: null,
      vessel: null,
      route: null,
      cargo: null,
      unit_type: saved[id]?.[0]?.unit_type ?? road.find((t) => t.truck_id === id)?.unit_type ?? null,
      gps: !!allTrucks.get(id)?.wialon_unit_id,
    }))
    .sort((a, b) => a.plate.localeCompare(b.plate));

  // Shunting jobs of the day, for "Add to allocation" (needs the allocation permission); numbered as on the allocation.
  const dayJobs = liveJobs
    .filter((j) => j.slot === slot)
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((j, i) => ({
      id: j.id,
      shunting: isShunting(j.id),
      label: `${i + 1}. ${(j.client_id && C.get(j.client_id)?.name) || (j.job_type_id && JT.get(j.job_type_id)?.name) || "Job"}${j.vessel ? ` · ${j.vessel}` : ""}`,
    }))
    .filter((j) => j.shunting)
    .map(({ id, label }) => ({ id, label }));

  const baseName = (id: string | null) => (allBases ?? []).find((b) => b.id === id)?.name;

  // Stage 2B: delivery trucks' steps (shunting trucks report trips instead) and trucks still out from earlier days
  const progressRes = await supabase.rpc("truck_progress", { p_date: date, p_base: base });
  const progress = toProgress(progressRes.data as Record<string, unknown>[] | null).filter((p) => {
    if (p.still_out) return true;
    const t = J.get(p.job_id)?.job_type_id;
    return !(t && JT.get(t)?.is_shunting);
  });

  return (
    <>
      <AppHeader profile={profile} baseName={bases.length > 1 ? undefined : baseName(base)} />
      <ShiftForm
        key={`${date}|${shift}|${base}`}
        date={date}
        today={today}
        minDate={minDate}
        maxDate={maxDate}
        shift={shift}
        base={base}
        baseName={baseName(base) ?? base}
        bases={bases.map((b) => ({ id: b.id, label: b.name }))}
        canPickBase={bases.length > 1}
        trucks={[...allocated, ...others]}
        saved={saved}
        road={road}
        status={report.data ?? null}
        canEnter={can(profile, "shift.enter")}
        canClose={can(profile, "shift.close")}
        canReopen={can(profile, "shift.reopen")}
        jobs={can(profile, "allocation.edit") && can(profile, "shift.enter") ? dayJobs : []}
        shifts={shiftsFor(hasShifts)}
        allocationLabel={
          hasShifts && liveJobs.length
            ? ownAllocation
              ? `${slotLabel(slot)} allocation`
              : `${slotLabel(slot)} allocation (no ${shift} shift allocation)`
            : null
        }
        fleet={(trucks.data ?? []).map((t) => ({ id: t.id, label: t.plate, base: baseName(t.base_id) ?? null, gps: !!t.wialon_unit_id }))}
        gpsVisits={gpsVisits}
        progress={progress}
      />
    </>
  );
}
