import type { Metadata } from "next";
import { AppHeader } from "@/components/app-header";
import { requirePerm } from "@/lib/auth";
import { can, myBases } from "@/lib/permissions";
import { addDays, formatDate, todayISO } from "@/lib/dates";
import { emptyDetails, newKey, type BusyEntry, type JobDetails, type JobDraft, type JobFileInfo, type JobFileState, type MasterData, type SiteOption } from "@/lib/allocation";
import { createClient } from "@/lib/supabase/server";
import { SLOTS, isSlot, type Slot } from "@/lib/shift";
import type { LoggedChange } from "@/lib/allocation-changes";
import { allocationFlags, nairobiHour, shortTime, type GpsInfo } from "@/lib/gps";
import { toProgress, type TruckProgress } from "@/lib/progress";
import { AllocationScreen } from "./allocation-screen";

export const metadata: Metadata = { title: "Allocation" };

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Small string hash so the form remounts when the saved data changes. */
function hash(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

export default async function AllocationPage({ searchParams }: PageProps<"/allocation">) {
  const profile = await requirePerm("allocation.view", "allocation.edit");
  const anyDate = can(profile, "any_date");
  const sp = await searchParams;
  const supabase = await createClient();

  const today = todayISO();
  // Without "Any date": yesterday .. tomorrow (the database enforces the same window).
  const minDate = anyDate ? undefined : addDays(today, -1);
  const maxDate = anyDate ? undefined : addDays(today, 1);
  let date = typeof sp.date === "string" && ISO.test(sp.date) ? sp.date : today;
  if ((minDate && date < minDate) || (maxDate && date > maxDate)) date = today;

  const { data: allBases } = await supabase.from("bases").select("id, name, has_shifts").eq("active", true).order("sort_order");
  const bases = myBases(profile, allBases ?? []);
  const requested = typeof sp.base === "string" ? sp.base : null;
  const base = bases.find((b) => b.id === requested)?.id ?? bases[0]?.id ?? profile.base_id ?? "mombasa";

  // Mombasa may allocate for the whole day or per shift. Which allocations does the day have?
  const hasShifts = !!(bases ?? []).find((b) => b.id === base)?.has_shifts;
  const { data: slotRows } = await supabase
    .from("allocation_jobs")
    .select("slot, statuses(name)")
    .eq("date", date)
    .eq("base_id", base);
  const liveSlots = SLOTS.filter((sl) =>
    (slotRows ?? []).some((r) => {
      const st = (Array.isArray(r.statuses) ? r.statuses[0] : r.statuses) as { name: string } | null;
      return r.slot === sl && st?.name !== "Cancelled";
    }),
  );
  // default: the latest allocation of the day (whole day if there is none)
  const slot: Slot = hasShifts ? (isSlot(sp.slot) ? sp.slot : (liveSlots[liveSlots.length - 1] ?? "day")) : "day";

  const prevDate = addDays(date, -1);
  const isToday = date === today;
  const [trucks, trailers, drivers, clients, places, jobTypes, cargoTypes, statuses, jobs, busyRows, changeRows, saveRow, lastReport, prevJobs, gpsDaily, gpsPos, dayAllocs, lastSync] = await Promise.all([
    supabase.from("trucks").select("id, plate, base_id, usual_driver_id, usual_trailer_id, wialon_unit_id").eq("active", true).is("merged_into_id", null).order("plate"),
    supabase.from("trailers").select("id, plate").eq("active", true).is("merged_into_id", null).order("plate"),
    supabase.from("drivers").select("id, full_name, first_name_only").eq("active", true).is("merged_into_id", null).order("full_name"),
    supabase.from("clients").select("id, name").eq("active", true).is("merged_into_id", null).order("name"),
    supabase.from("places").select("id, name").eq("active", true).is("merged_into_id", null).order("name"),
    supabase.from("job_types").select("id, name").eq("active", true).order("sort_order"),
    supabase.from("cargo_types").select("id, name").eq("active", true).order("sort_order"),
    supabase.from("statuses").select("id, name, is_final, system_only, step, problem").eq("active", true).eq("system_only", false).order("sort_order"),
    supabase
        .from("allocation_jobs")
        .select(
          "id, job_type_id, status_id, client_id, vessel, cargo_type_id, from_place_id, to_place_id, note, created_at, client_unknown, instruction_by, allocation_job_sites(wialon_geofence_id), allocation_trucks(id, truck_id, trailer_id, driver_id, remarks, status, truck_status_id, created_at, job_file, job_file_state)",
        )
        .eq("date", date)
        .eq("base_id", base)
        .eq("slot", slot)
        .order("created_at"),
    supabase
      .from("allocation_trucks")
      .select("truck_id, driver_id, trailer_id, base_id, job_id, allocation_jobs(client_id, job_type_id, to_place_id)")
      .eq("date", date)
      .eq("status", "active")
      .neq("base_id", base),
    supabase
      .from("allocation_changes")
      .select("id, job_id, kind, detail, reason, note, by_name, created_at")
      .eq("date", date)
      .eq("base_id", base)
      .order("created_at"),
    supabase.from("allocation_saves").select("saved_at, saved_by_name").eq("date", date).eq("base_id", base).eq("slot", slot).maybeSingle(),
    (slot === "day"
      ? supabase.from("reports").select("created_at").eq("kind", "allocation").eq("date", date).eq("base_id", base).is("shift", null)
      : supabase.from("reports").select("created_at").eq("kind", "allocation").eq("date", date).eq("base_id", base).eq("shift", slot)
    )
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    // yesterday's and today's allocations, to copy from (staff only see yesterday onwards; RLS decides)
    supabase
      .from("allocation_jobs")
      .select("date, slot, job_type_id, status_id, client_id, vessel, cargo_type_id, from_place_id, to_place_id, note, created_at, allocation_trucks(truck_id, trailer_id, driver_id, remarks, status, truck_status_id, created_at)")
      .in("date", [prevDate, date])
      .eq("base_id", base)
      .order("created_at"),
    // GPS: km that day, and where each truck is now (today only)
    supabase.from("gps_daily").select("truck_id, km").eq("date", date),
    isToday
      ? supabase.from("gps_last_position").select("truck_id, at, place, speed, lat, lon")
      : Promise.resolve({ data: [] as { truck_id: string; at: string; place: string | null; speed: number; lat: number; lon: number }[] }),
    // every truck allocated that day, any base and shift (for "moving with no allocation")
    supabase.from("allocation_trucks").select("truck_id, base_id, allocation_jobs(statuses(name))").eq("date", date).eq("status", "active"),
    supabase.from("gps_sync_log").select("at").eq("ok", true).neq("mode", "positions").order("at", { ascending: false }).limit(1).maybeSingle(),
  ]);

  // Stage 2: exact sites (with their clients and places), and each owner's open Job Files
  const canEditHere = can(profile, "allocation.edit");
  const [geofences, clientSites, placeSites, siteAreas, ownerFiles, progressRows] = await Promise.all([
    supabase.from("gps_geofences").select("wialon_id, name, site_type").order("name"),
    supabase.from("client_geofences").select("client_id, wialon_geofence_id"),
    supabase.from("place_geofences").select("place_id, wialon_geofence_id"),
    supabase.from("site_settings").select("wialon_geofence_id, area"),
    canEditHere ? supabase.rpc("owner_open_files") : Promise.resolve({ data: [] as { client_id: string; open_files: number }[] }),
    // Stage 2B: each truck's steps, and trucks still out from earlier days
    supabase.rpc("truck_progress", { p_date: date, p_base: base }),
  ]);
  const progressList = toProgress(progressRows.data as Record<string, unknown>[] | null);
  const progress: Record<string, TruckProgress> = Object.fromEntries(progressList.filter((p) => !p.still_out).map((p) => [p.line_id, p]));
  const stillOut = progressList.filter((p) => p.still_out);
  const areaOf = new Map((siteAreas.data ?? []).map((a) => [Number(a.wialon_geofence_id), a.area as string | null]));
  const sites: SiteOption[] = (geofences.data ?? []).map((g) => {
    const id = Number(g.wialon_id);
    const area = areaOf.get(id);
    return {
      id,
      label: area ? `${g.name} · ${area}` : g.name,
      client_ids: (clientSites.data ?? []).filter((c) => Number(c.wialon_geofence_id) === id).map((c) => c.client_id),
      place_ids: (placeSites.data ?? []).filter((c) => Number(c.wialon_geofence_id) === id).map((c) => c.place_id),
    };
  });

  const master: MasterData = {
    trucks: (trucks.data ?? []).map((t) => ({
      id: t.id,
      label: t.plate,
      base_id: t.base_id,
      usual_driver_id: t.usual_driver_id,
      usual_trailer_id: t.usual_trailer_id,
      gps: !!t.wialon_unit_id,
    })),
    trailers: (trailers.data ?? []).map((t) => ({ id: t.id, label: t.plate })),
    drivers: (drivers.data ?? []).map((d) => ({ id: d.id, label: d.full_name, first_name_only: d.first_name_only })),
    clients: (clients.data ?? []).map((c) => ({ id: c.id, label: c.name })),
    places: (places.data ?? []).map((p) => ({ id: p.id, label: p.name })),
    jobTypes: (jobTypes.data ?? []).map((j) => ({ id: j.id, label: j.name })),
    cargoTypes: (cargoTypes.data ?? []).map((c) => ({ id: c.id, label: c.name })),
    statuses: (statuses.data ?? []).map((s) => ({ id: s.id, label: s.name })),
    problems: (statuses.data ?? []).filter((s) => s.problem).map((s) => ({ id: s.id, label: s.name })),
    jobStatusIds: (statuses.data ?? []).filter((s) => s.step || s.name === "Completed").map((s) => s.id),
    sites,
    ownerFiles: Object.fromEntries(((ownerFiles.data ?? []) as { client_id: string; open_files: number }[]).map((o) => [o.client_id, o.open_files])),
  };

  const cancelled = (statuses.data ?? []).find((s) => s.name === "Cancelled")?.id;
  const initialJobs: JobDraft[] = (jobs.data ?? [])
    .filter((j) => j.status_id !== cancelled)
    .map((j) => ({
      key: j.id,
      id: j.id,
      job_type_id: j.job_type_id,
      status_id: j.status_id,
      client_id: j.client_id,
      vessel: j.vessel ?? "",
      cargo_type_id: j.cargo_type_id,
      from_place_id: j.from_place_id,
      to_place_id: j.to_place_id,
      note: j.note ?? "",
      details: savedDetails(j),
      trucks: (j.allocation_trucks ?? [])
        .filter((t) => t.status === "active")
        .sort((a, b) => a.created_at.localeCompare(b.created_at))
        .map((t) => ({
          key: t.id,
          id: t.id,
          truck_id: t.truck_id,
          trailer_id: t.trailer_id,
          driver_id: t.driver_id,
          remarks: t.remarks ?? "",
          status_id: t.truck_status_id,
        })),
    }));

  // what the screen shows about each job's Job File (payer, owner): names only
  const commonFiles = [...new Set(initialJobs.map((j) => j.details?.job_file).filter((f): f is string => !!f))];
  if (commonFiles.length && can(profile, "allocation.edit", "job_control")) {
    const found = await Promise.all(commonFiles.slice(0, 20).map((f) => supabase.rpc("job_file_find", { p_q: f, p_client: null })));
    const info = new Map<string, JobFileInfo>();
    found.forEach((r) => ((r.data ?? []) as JobFileInfo[]).forEach((f) => info.set(f.name, { ...f, owner_ids: f.owner_ids ?? [] })));
    for (const j of initialJobs) if (j.details?.job_file) j.details.file_info = info.get(j.details.job_file) ?? null;
  }
  // Job File state of each line (why there is none), by allocation line
  const jobFileStates: Record<string, JobFileState | null> = Object.fromEntries(
    (jobs.data ?? []).flatMap((j) => (j.allocation_trucks ?? []).map((t) => [t.id, (t.job_file_state as JobFileState | null) ?? null])),
  );

  // Job File (Ethos Sales Order) of each allocated truck, by allocation line
  const jobFiles: Record<string, string | null> = Object.fromEntries(
    (jobs.data ?? []).flatMap((j) => (j.allocation_trucks ?? []).map((t) => [t.id, (t as { job_file?: string | null }).job_file ?? null])),
  );

  const name = (list: { id: string; label: string }[], id: string | null | undefined) =>
    id ? list.find((x) => x.id === id)?.label : undefined;
  const baseName = (id: string) => (allBases ?? []).find((b) => b.id === id)?.name ?? id;
  const busy: BusyEntry[] = (busyRows.data ?? []).map((r) => {
    const j = (Array.isArray(r.allocation_jobs) ? r.allocation_jobs[0] : r.allocation_jobs) as {
      client_id: string | null;
      job_type_id: string | null;
      to_place_id: string | null;
    } | null;
    const what = name(master.clients, j?.client_id) ?? name(master.jobTypes, j?.job_type_id) ?? "another job";
    const to = name(master.places, j?.to_place_id);
    return {
      truck_id: r.truck_id,
      driver_id: r.driver_id,
      trailer_id: r.trailer_id,
      job_id: r.job_id,
      label: `${baseName(r.base_id)}: ${what}${to ? ` → ${to}` : ""}`,
    };
  });

  // GPS
  const gps: Record<string, GpsInfo> = {};
  for (const d of gpsDaily.data ?? []) gps[d.truck_id] = { km: Number(d.km) };
  for (const p of gpsPos.data ?? []) gps[p.truck_id] = { ...(gps[p.truck_id] ?? { km: null }), at: p.at, place: p.place, speed: p.speed, lat: p.lat, lon: p.lon };
  const liveAllocs = (dayAllocs.data ?? []).filter((r) => {
    const j = (Array.isArray(r.allocation_jobs) ? r.allocation_jobs[0] : r.allocation_jobs) as { statuses: unknown } | null;
    const st = (Array.isArray(j?.statuses) ? j?.statuses[0] : j?.statuses) as { name: string } | null | undefined;
    return st?.name !== "Cancelled";
  });
  const flags = (gpsDaily.data ?? []).length
    ? allocationFlags({
        date,
        today,
        hour: nairobiHour(),
        base,
        trucks: (trucks.data ?? []).map((t) => ({ id: t.id, plate: t.plate, base_id: t.base_id, gps: !!t.wialon_unit_id })),
        allocatedHere: new Set(liveAllocs.filter((r) => r.base_id === base).map((r) => r.truck_id)),
        allocatedAnywhere: new Set(liveAllocs.map((r) => r.truck_id)),
        km: new Map((gpsDaily.data ?? []).map((d) => [d.truck_id, Number(d.km)])),
      })
    : { idle: [], unallocated: [] };

  const currentBase = (bases ?? []).find((b) => b.id === base);
  // the change log of this allocation's jobs only
  const slotJobIds = new Set((jobs.data ?? []).map((j) => j.id));
  const changes = ((changeRows.data ?? []) as LoggedChange[]).filter((c) => slotJobIds.has(c.job_id));
  const allocatedId = master.statuses.find((s) => s.label === "Allocated")?.id ?? null;
  // A new allocation starts empty, with a button to copy the one before it.
  const copySource = copySources(slot, hasShifts)
    .map(([back, sl]) => {
      const d = back ? prevDate : date;
      const list = (prevJobs.data ?? []).filter(
        (j) => j.date === d && j.slot === sl && j.status_id !== cancelled && (j.allocation_trucks ?? []).some((t) => t.status === "active"),
      );
      return { back, sl, d, list };
    })
    .find((c) => c.list.length);
  const copyLabel = copySource
    ? copySource.back
      ? `${formatDate(copySource.d)}'s ${copySource.sl === "day" ? "allocation" : `${copySource.sl} shift allocation`}`
      : `the ${copySource.sl === "day" ? "whole-day" : `${copySource.sl} shift`} allocation`
    : "";
  const copyJobs: JobDraft[] = (copySource?.list ?? [])
    .map((j) => ({
      key: newKey(),
      job_type_id: j.job_type_id,
      // the same day keeps each job's status (On Way stays On Way); a new day starts Allocated
      status_id: copySource?.back ? allocatedId : j.status_id,
      client_id: j.client_id,
      vessel: j.vessel ?? "",
      cargo_type_id: j.cargo_type_id,
      from_place_id: j.from_place_id,
      to_place_id: j.to_place_id,
      note: j.note ?? "",
      details: emptyDetails(),
      trucks: (j.allocation_trucks ?? [])
        .filter((t) => t.status === "active")
        .sort((a, b) => a.created_at.localeCompare(b.created_at))
        .map((t) => ({
          key: newKey(),
          truck_id: t.truck_id,
          trailer_id: t.trailer_id,
          driver_id: t.driver_id,
          remarks: t.remarks ?? "",
          status_id: copySource?.back ? null : t.truck_status_id,
        })),
    }))
    .filter((j) => j.trucks.length);

  return (
    <>
      <AppHeader profile={profile} baseName={bases.length > 1 ? undefined : currentBase?.name} />
      <AllocationScreen
        // remount with fresh data after every save / reload
        key={`${date}|${base}|${slot}|${hash(JSON.stringify(initialJobs))}|${changes.length}`}
        date={date}
        slot={slot}
        slots={hasShifts ? liveSlots : null}
        today={today}
        minDate={minDate}
        maxDate={maxDate}
        base={base}
        bases={(bases ?? []).map((b) => ({ id: b.id, label: b.name }))}
        canPickBase={bases.length > 1}
        canEdit={can(profile, "allocation.edit")}
        canReport={can(profile, "reports")}
        canJobFile={can(profile, "allocation.edit", "job_control")}
        jobFiles={jobFiles}
        jobFileStates={jobFileStates}
        master={master}
        initialJobs={initialJobs}
        busy={busy}
        defaultStatusId={allocatedId}
        cancelledId={cancelled ?? null}
        changes={changes}
        saved={saveRow.data ? { at: saveRow.data.saved_at, by: saveRow.data.saved_by_name } : null}
        lastSharedAt={lastReport.data?.created_at ?? null}
        copyFrom={copyJobs.length ? { label: copyLabel, jobs: copyJobs } : undefined}
        gps={gps}
        gpsFlags={{ ...flags, updatedAt: lastSync.data?.at ?? null }}
        gpsUpdated={lastSync.data?.at ? shortTime(lastSync.data.at) : null}
        progress={progress}
        stillOut={stillOut}
      />
    </>
  );
}

/**
 * Where a new allocation can be copied from, nearest first: [from yesterday?, slot].
 * A shift copies the shift before it (the 1st copies last night's 3rd); the whole day copies yesterday.
 */
function copySources(slot: Slot, hasShifts: boolean): [boolean, Slot][] {
  const yesterday: [boolean, Slot][] = [[true, "day"], ...(hasShifts ? ([[true, "3rd"], [true, "2nd"], [true, "1st"]] as [boolean, Slot][]) : [])];
  switch (slot) {
    case "3rd":
      return [[false, "2nd"], [false, "1st"], [false, "day"]];
    case "2nd":
      return [[false, "1st"], [false, "day"]];
    case "1st":
      return [[false, "day"], [true, "3rd"], [true, "2nd"], [true, "1st"], [true, "day"]];
    default:
      return yesterday;
  }
}

type SavedJobRow = {
  client_unknown?: boolean | null;
  instruction_by?: string | null;
  allocation_job_sites?: { wialon_geofence_id: number | string }[] | null;
  allocation_trucks?: { status: string; job_file?: string | null; job_file_state?: string | null }[] | null;
};

/**
 * A saved job's Stage 2 details. The job's Job File (or why there is none) is shown only when every
 * truck has the same one; otherwise the trucks keep their own and the screen says they differ.
 */
function savedDetails(j: SavedJobRow): JobDetails {
  const lines = (j.allocation_trucks ?? []).filter((t) => t.status === "active");
  const files = new Set(lines.map((t) => t.job_file ?? null));
  const states = new Set(lines.map((t) => (t.job_file ? "file" : (t.job_file_state ?? null))));
  const d: JobDetails = {
    client_unknown: !!j.client_unknown,
    instruction_by: j.instruction_by ?? "",
    site_ids: (j.allocation_job_sites ?? []).map((s) => Number(s.wialon_geofence_id)),
  };
  if (!lines.length) return { ...d, job_file: null, job_file_state: null };
  if (files.size === 1) {
    const f = [...files][0];
    d.job_file = f;
    if (!f && states.size === 1) d.job_file_state = ([...states][0] as JobFileState | null) ?? null;
  }
  return d;
}
