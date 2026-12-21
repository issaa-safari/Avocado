// Job Control: works out truck jobs from GPS and checks them against allocations and Ethos.
// Pure functions only (no database): the loader is job-control-data.ts. All limits come from
// job-control-settings.ts.
import { JOB_CONTROL, type JobControlSettings } from "./job-control-settings";

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------
export type JcTruck = { id: string; plate: string; base_id: string | null; gps: boolean };
export type JcVisit = {
  truck_id: string;
  geofence_id: number | null;
  name: string;
  type: string;
  arrived_at: string;
  left_at: string;
  ongoing: boolean;
};
export type JcStop = {
  truck_id: string;
  started_at: string;
  ended_at: string;
  minutes: number;
  geofence_ids: number[];
  place: string | null;
};
export type JcLine = {
  id: string;
  job_id: string;
  truck_id: string;
  date: string;
  slot: string | null;
  job_file: string | null;
  client_id: string | null;
  client: string | null;
  to_place_id: string | null;
  to_place: string | null;
  /** Wialon geofences of the job's "from" place (place_geofences; Autoport CFS = loading for its jobs). */
  from_geofence_ids: number[];
  base_id: string | null;
};
export type JcNote = {
  name: string;
  truck_id: string | null;
  plate: string | null;
  so_name: string | null;
  posting_date: string;
  status: string | null;
  docstatus: number;
  is_return: boolean;
  per_billed: number | null;
  slips: string[];
  customer_name: string | null;
};
export type JcOrderItem = { qty: number | null; uom: string | null; delivered_qty: number | null };
export type JcOrder = {
  name: string;
  status: string | null;
  docstatus: number;
  customer_name: string | null;
  consignee: string | null;
  bl_number: string | null;
  job_location: string | null;
  created_at: string | null;
  items: JcOrderItem[];
};
export type JcDaily = { truck_id: string; date: string; km: number };
export type JcTripLine = { id: string; truck_id: string; plate: string; date: string; shift: string; dn: string | null };

export type JcInput = {
  now: Date;
  trucks: JcTruck[];
  geofences: { wialon_id: number; name: string; type: string }[];
  visits: JcVisit[];
  stops: JcStop[];
  lines: JcLine[];
  /** When each truck reached startKm after leaving a yard: key `${truck_id}|${after}` -> time. */
  kmReached: Map<string, string>;
  notes: JcNote[];
  /** Notes not fully billed, any date (for "Delivered, not invoiced"). */
  unbilled: JcNote[];
  orders: JcOrder[];
  daily: JcDaily[];
  tripLines: JcTripLine[];
  /** Customer visits with each client's free hours (from waitingRows). */
  waiting: { id: string; plate: string; site: string; client: string | null; arrived_at: string; hours: number; free_hours: number; over: number; ongoing: boolean }[];
};

// ---------------------------------------------------------------------------
// Nairobi time (UTC+3 all year)
// ---------------------------------------------------------------------------
const EAT = 3 * 3600_000;
const ms = (ts: string) => Date.parse(ts);
export const nbDate = (ts: string | number) => new Date((typeof ts === "number" ? ts : ms(ts)) + EAT).toISOString().slice(0, 10);
export const nbHour = (ts: string | number) => new Date((typeof ts === "number" ? ts : ms(ts)) + EAT).getUTCHours();
/** Instant of an hour on a Nairobi date (hour may be 24 = end of day). */
export const nbAt = (date: string, hour = 0) => Date.parse(`${date}T00:00:00+03:00`) + hour * 3600_000;
export const shiftDate = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400_000).toISOString().slice(0, 10);
const iso = (t: number) => new Date(t).toISOString();

/** Same rule as app.slip_numbers in the database: "04317", "4317_" -> "4317". */
export function slipNumbers(text: string | null | undefined): string[] {
  const out = new Set<string>();
  for (const m of (text ?? "").matchAll(/\d+/g)) {
    if (m[0].length < 3 || m[0].length > 7) continue;
    const n = m[0].replace(/^0+/, "");
    if (n) out.add(n);
  }
  return [...out];
}

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------
export type StartReason = "site" | "stop" | "km" | "allocation";
export type EndReason = "yard_after_customer" | "origin_yard" | "new_allocation";
export type Job = {
  truck_id: string;
  departed_at: string;
  origin: string | null;
  origin_geofence_id: number | null;
  started_at: string;
  start_reason: StartReason;
  start_place: string | null;
  customer_at: string | null;
  customer: string | null;
  ended_at: string | null;
  end_reason: EndReason | null;
  /** Allocation lines this job ran on (first = the one it started on). Empty = no allocation. */
  lines: JcLine[];
};

/** The same job on another day: same allocation job, same Job File, or same client and destination. */
export function sameJob(a: JcLine, b: JcLine): boolean {
  if (a.job_id === b.job_id) return true;
  if (a.job_file && b.job_file) return a.job_file === b.job_file;
  return a.client_id === b.client_id && a.to_place_id === b.to_place_id;
}

/** Allocation lines a job starting at `ts` belongs to: that day's, or the previous day's before 06:00. */
export function linesFor(lines: JcLine[], truckId: string, ts: string, s: JobControlSettings = JOB_CONTROL): JcLine[] {
  const day = nbDate(ts);
  const own = lines.filter((l) => l.truck_id === truckId);
  if (nbHour(ts) < s.nightGraceHour) {
    const prev = own.filter((l) => l.date === shiftDate(day, -1));
    if (prev.length) return prev;
  }
  return own.filter((l) => l.date === day);
}

/** Pick the line for a job: one with a Job File first, then the earliest slot. */
const mainLine = (ls: JcLine[]) => [...ls].sort((a, b) => Number(!a.job_file) - Number(!b.job_file) || (a.slot ?? "").localeCompare(b.slot ?? ""))[0];

export function kmKey(truckId: string, after: string) {
  return `${truckId}|${after}`;
}

/** Yard departures the km rule needs an answer for (ask public.gps_km_reached about these). */
export function departures(visits: JcVisit[]): { truck_id: string; after: string }[] {
  return visits.filter((v) => v.type === "yard" && !v.ongoing).map((v) => ({ truck_id: v.truck_id, after: iso(ms(v.left_at)) }));
}

export function detectJobs(input: Pick<JcInput, "now" | "trucks" | "visits" | "stops" | "lines" | "kmReached" | "geofences">, s: JobControlSettings = JOB_CONTROL): Job[] {
  const known = new Set(
    input.geofences.filter((g) => s.knownSiteTypes.includes(g.type) && !s.notKnownSites.includes(g.name)).map((g) => g.wialon_id),
  );
  const jobs: Job[] = [];
  for (const truck of input.trucks) {
    const visits = input.visits.filter((v) => v.truck_id === truck.id).sort((a, b) => ms(a.arrived_at) - ms(b.arrived_at));
    const stops = input.stops.filter((v) => v.truck_id === truck.id).sort((a, b) => ms(a.started_at) - ms(b.started_at));
    const lines = input.lines.filter((l) => l.truck_id === truck.id).sort((a, b) => a.date.localeCompare(b.date));
    const yardVisits = visits.filter((v) => v.type === "yard");
    // A yard that is the "from" place of the truck's allocation that day counts as its loading site.
    const loadingYard = (v: JcVisit) =>
      v.type === "yard" && v.geofence_id != null && linesFor(lines, truck.id, v.arrived_at, s).some((l) => l.from_geofence_ids.includes(v.geofence_id!));
    const startSite = (v: JcVisit) => s.startSiteTypes.includes(v.type) || loadingYard(v);

    let cursor = -Infinity;
    let pseudo: { at: number; origin: string | null; origin_id: number | null } | null = null;
    for (;;) {
      // the next departure: a real yard departure after the cursor, or the start of a new allocation
      let dep: { at: number; origin: string | null; origin_id: number | null };
      if (pseudo) {
        dep = pseudo;
        pseudo = null;
      } else {
        const y = yardVisits.find((v) => !v.ongoing && ms(v.left_at) > cursor && ms(v.arrived_at) >= cursor);
        if (!y) break;
        dep = { at: ms(y.left_at), origin: y.name, origin_id: y.geofence_id };
      }
      const nextYard = yardVisits.find((v) => ms(v.arrived_at) > dep.at);
      const windowEnd = nextYard ? ms(nextYard.arrived_at) : Infinity;

      const cands: { at: number; reason: StartReason; place: string | null; customer: boolean }[] = [];
      const site = visits.find((v) => ms(v.arrived_at) > dep.at && ms(v.arrived_at) <= windowEnd && startSite(v));
      if (site) cands.push({ at: ms(site.arrived_at), reason: "site", place: site.name, customer: site.type === "customer" });
      const stop = stops.find(
        (p) => ms(p.started_at) >= dep.at && ms(p.started_at) < windowEnd && p.minutes >= s.stopMinutes && !p.geofence_ids.some((g) => known.has(g)),
      );
      if (stop) cands.push({ at: ms(stop.started_at), reason: "stop", place: stop.place, customer: false });
      const km = input.kmReached.get(kmKey(truck.id, iso(dep.at)));
      if (km && ms(km) <= windowEnd) cands.push({ at: ms(km), reason: "km", place: null, customer: false });
      if (!cands.length) {
        if (!nextYard) break;
        cursor = dep.at;
        continue;
      }
      const start = cands.sort((a, b) => a.at - b.at)[0];
      const startIso = iso(start.at);
      // the allocation on the day the job started; else the one on the day the truck left the yard (a truck that
      // leaves in the evening and arrives after midnight, or days later, is on the allocation it left on)
      let startLines = linesFor(lines, truck.id, startIso, s);
      if (!startLines.length) {
        const depDay = nbDate(dep.at);
        const firstDay = nbHour(dep.at) < s.nightGraceHour ? shiftDate(depDay, -1) : depDay;
        const between = lines.filter((l) => l.date >= firstDay && l.date <= nbDate(start.at));
        const last = between.length ? between[between.length - 1].date : null;
        startLines = last ? between.filter((l) => l.date === last) : [];
      }
      const main = startLines.length ? mainLine(startLines) : null;

      const cust = start.customer ? { at: start.at, name: start.place } : (() => {
        const v = visits.find((x) => x.type === "customer" && ms(x.arrived_at) >= start.at);
        return v ? { at: ms(v.arrived_at), name: v.name } : null;
      })();

      const ends: { at: number; reason: EndReason }[] = [];
      if (cust) {
        const y = yardVisits.find((v) => ms(v.arrived_at) > cust.at);
        if (y) ends.push({ at: ms(y.arrived_at), reason: "yard_after_customer" });
      }
      if (dep.origin_id != null) {
        const back = yardVisits.find((v) => v.geofence_id === dep.origin_id && ms(v.arrived_at) > start.at);
        if (back) ends.push({ at: ms(back.arrived_at), reason: "origin_yard" });
      }
      const startDay = main?.date ?? nbDate(start.at);
      const next = lines.find((l) => l.date > startDay && (!main || !sameJob(main, l)));
      if (next) ends.push({ at: Math.max(nbAt(next.date, 0), start.at + 1), reason: "new_allocation" });
      const end = ends.sort((a, b) => a.at - b.at)[0] ?? null;

      if (cust && end && cust.at > end.at) cust.at = NaN;
      const custOk = cust && !Number.isNaN(cust.at);
      const endDay = end ? nbDate(end.at - 1) : nbDate(input.now.getTime());
      jobs.push({
        truck_id: truck.id,
        departed_at: iso(dep.at),
        origin: dep.origin,
        origin_geofence_id: dep.origin_id,
        started_at: startIso,
        start_reason: start.reason,
        start_place: start.place,
        customer_at: custOk ? iso(cust!.at) : null,
        customer: custOk ? cust!.name : null,
        ended_at: end ? iso(end.at) : null,
        end_reason: end?.reason ?? null,
        lines: main
          ? [main, ...lines.filter((l) => l !== main && l.date > main.date && l.date <= endDay && sameJob(main, l))]
          : [],
      });
      if (!end) break; // still out: later yards on the way don't start a new job
      cursor = end.at;
      if (end.reason === "new_allocation") pseudo = { at: end.at, origin: dep.origin, origin_id: dep.origin_id };
    }
  }
  return jobs.sort((a, b) => ms(a.started_at) - ms(b.started_at));
}

// ---------------------------------------------------------------------------
// Job Files
// ---------------------------------------------------------------------------
export const isOpenOrder = (o: Pick<JcOrder, "docstatus" | "status">) =>
  o.docstatus === 1 && !["Completed", "Closed", "Cancelled"].includes(o.status ?? "");

/** Delivered vs remaining, only when every line is in the same unit. Uses Ethos's own delivered quantity. */
export function quantities(items: JcOrderItem[]): { uom: string; qty: number; delivered: number; remaining: number } | null {
  const units = new Set(items.map((i) => (i.uom ?? "").trim().toLowerCase()));
  if (!items.length || units.size !== 1 || units.has("")) return null;
  const qty = items.reduce((t, i) => t + (i.qty ?? 0), 0);
  const delivered = items.reduce((t, i) => t + (i.delivered_qty ?? 0), 0);
  return { uom: items[0].uom!.trim(), qty, delivered, remaining: Math.max(0, qty - delivered) };
}

// ---------------------------------------------------------------------------
// Flags
// ---------------------------------------------------------------------------
export type Level = "red" | "amber";
export type JobRow = Job & { plate: string; base_id: string | null; job_file: string | null; file_from_note: string | null };
/**
 * The sections that count as "to check": the Home tile and the Job control page both use this list,
 * so their totals are always the same. Order = order on the page.
 */
export const COUNTED_SECTIONS = [
  { key: "unauthorised", label: "Unauthorised", href: "#unauthorised" },
  { key: "noJobFile", label: "No Job File", href: "#no-file" },
  { key: "wrongJobFile", label: "Wrong Job File", href: "#wrong-file" },
  { key: "noDeliveryNote", label: "No delivery note", href: "#no-note" },
  { key: "clientDelay", label: "Client delay", href: "#delay" },
  { key: "truckNotUsed", label: "Truck not used", href: "#not-used" },
  { key: "fileNoTruck", label: "Job File, no truck", href: "#file-no-truck" },
  { key: "slipNotInEthos", label: "Slip not in Ethos", href: "#slips" },
  { key: "unbilled", label: "Not invoiced", href: "#unbilled" },
] as const;
export type CountedKey = (typeof COUNTED_SECTIONS)[number]["key"];

export function countToCheck(r: Pick<JcResult, CountedKey>): number {
  return COUNTED_SECTIONS.reduce((n, s) => n + r[s.key].length, 0);
}

export type JcResult = {
  jobs: JobRow[];
  unauthorised: JobRow[];
  noJobFile: (JobRow & { level: Level; red_at: string })[];
  wrongJobFile: { line: JcLine; plate: string; notes: { name: string; so_name: string | null }[] }[];
  noDeliveryNote: { truck_id: string; plate: string; customer: string | null; reached_at: string; due: string; job_file: string | null }[];
  truckNotUsed: { truck_id: string; plate: string; base_id: string | null; date: string; km: number }[];
  slipNotInEthos: { id: string; plate: string; date: string; shift: string; dn: string }[];
  clientDelay: JcInput["waiting"];
  activeFiles: ActiveFile[];
  fileNoTruck: ActiveFile[];
  oldFiles: ActiveFile[];
  unbilled: UnbilledGroup[];
  unbilledOld: UnbilledGroup[];
  noGps: { truck_id: string; plate: string; base_id: string | null; job_file: string | null }[];
  count: number;
};
export type ActiveFile = JcOrder & {
  trucks: string[];
  last_truck_at: string | null;
  notes: number;
  qty: ReturnType<typeof quantities>;
};
export type UnbilledGroup = { so_name: string | null; customer: string | null; notes: number; oldest: string; newest: string; examples: string[] };

export function groupUnbilled(notes: JcNote[]): UnbilledGroup[] {
  const by = new Map<string, JcNote[]>();
  for (const n of notes) by.set(n.so_name ?? "", [...(by.get(n.so_name ?? "") ?? []), n]);
  return [...by.entries()]
    .map(([so, ns]) => {
      const d = ns.map((n) => n.posting_date).sort();
      return {
        so_name: so || null,
        customer: ns.find((n) => n.customer_name)?.customer_name ?? null,
        notes: ns.length,
        oldest: d[0],
        newest: d[d.length - 1],
        examples: ns.map((n) => n.name).sort().slice(0, 5),
      };
    })
    .sort((a, b) => b.notes - a.notes || a.oldest.localeCompare(b.oldest));
}

/** A note waiting for an invoice: submitted, not a return, not cancelled or closed, not fully billed, old enough. */
export function isUnbilled(n: JcNote, today: string, s: JobControlSettings = JOB_CONTROL) {
  return (
    n.docstatus === 1 &&
    !n.is_return &&
    !["Cancelled", "Closed", "Completed", "Return Issued"].includes(n.status ?? "") &&
    (n.per_billed ?? 0) < 100 &&
    n.posting_date <= shiftDate(today, -s.unbilledAfterDays)
  );
}

export function jobControl(input: JcInput, s: JobControlSettings = JOB_CONTROL): JcResult {
  const now = input.now.getTime();
  const today = nbDate(now);
  const truckById = new Map(input.trucks.map((t) => [t.id, t]));
  const plate = (id: string) => truckById.get(id)?.plate ?? "?";
  const notesOf = (truckId: string, from: string, to: string) =>
    input.notes.filter((n) => n.truck_id === truckId && n.docstatus === 1 && n.posting_date >= from && n.posting_date <= to);

  const gpsTrucks = input.trucks.filter((t) => t.gps);
  const jobs: JobRow[] = detectJobs({ ...input, trucks: gpsTrucks }, s).map((j) => {
    const line = j.lines[0];
    const day = line?.date ?? nbDate(j.started_at);
    const note = line?.job_file ? null : notesOf(j.truck_id, shiftDate(day, -s.noteEarlyDays), day).find((n) => n.so_name);
    return {
      ...j,
      plate: plate(j.truck_id),
      base_id: truckById.get(j.truck_id)?.base_id ?? null,
      job_file: line?.job_file ?? null,
      file_from_note: note?.so_name ?? null,
    };
  });
  const shown = jobs.filter((j) => nbDate(j.started_at) >= shiftDate(today, -s.showDays));

  // Unauthorised: a job with no allocation (a truck still out on an earlier job never starts a new one).
  // Only from the day the truck's base started entering allocations in the app.
  const firstAlloc = new Map<string, string>();
  const isTest = (l: JcLine) => s.testAllocations.some((x) => x.base === l.base_id && x.date === l.date);
  for (const l of input.lines) {
    if (isTest(l)) continue;
    const b = l.base_id ?? "";
    if (!firstAlloc.has(b) || l.date < firstAlloc.get(b)!) firstAlloc.set(b, l.date);
  }
  const anyFirst = [...firstAlloc.values()].sort()[0];
  const baseStarted = (j: JobRow) => {
    const from = (j.base_id && firstAlloc.get(j.base_id)) || (j.base_id ? undefined : anyFirst);
    return !!from && nbDate(j.started_at) >= from;
  };
  const unauthorised = shown.filter((j) => !j.lines.length && baseStarted(j));

  // No Job File: amber from the start, red at 18:00 (or 09:00 next day when it started after 18:00).
  // One flag per allocation line, from its first job.
  const seen = new Set<string>();
  const noJobFile: JcResult["noJobFile"] = [];
  for (const j of shown) {
    const line = j.lines[0];
    if (!line || line.job_file || j.file_from_note || seen.has(line.id)) continue;
    seen.add(line.id);
    const d = nbDate(j.started_at);
    const red = nbHour(j.started_at) >= s.noFileRedHour ? nbAt(shiftDate(d, 1), s.noFileRedNextDayHour) : nbAt(d, s.noFileRedHour);
    noJobFile.push({ ...j, level: now >= red ? "red" : "amber", red_at: iso(red) });
  }

  // Wrong Job File: the truck's delivery note that day is on a different Sales Order
  const wrongJobFile: JcResult["wrongJobFile"] = [];
  for (const line of input.lines.filter((l) => l.job_file && l.date >= shiftDate(today, -s.showDays))) {
    const ns = notesOf(line.truck_id, shiftDate(line.date, -s.noteEarlyDays), line.date).filter((n) => n.so_name);
    if (ns.length && !ns.some((n) => n.so_name === line.job_file)) {
      wrongJobFile.push({ line, plate: plate(line.truck_id), notes: ns.map((n) => ({ name: n.name, so_name: n.so_name })) });
    }
  }

  // No delivery note: reached a customer, no note for the truck by the end of the next day
  const noDeliveryNote: JcResult["noDeliveryNote"] = [];
  const ndSeen = new Set<string>();
  for (const j of shown.filter((x) => x.customer_at)) {
    const reachedDay = nbDate(j.customer_at!);
    const key = `${j.truck_id}|${reachedDay}`;
    if (ndSeen.has(key)) continue;
    ndSeen.add(key);
    const due = nbAt(shiftDate(reachedDay, s.noteDueDays), 24);
    if (now < due) continue;
    const from = shiftDate(j.lines[0]?.date ?? nbDate(j.started_at), -s.noteEarlyDays);
    if (notesOf(j.truck_id, from, shiftDate(reachedDay, s.noteDueDays)).length) continue;
    noDeliveryNote.push({ truck_id: j.truck_id, plate: j.plate, customer: j.customer, reached_at: j.customer_at!, due: iso(due), job_file: j.job_file ?? j.file_from_note });
  }

  // Truck not used: no allocation and parked all day (yesterday, and today from 18:00), not out on a job
  const days = [shiftDate(today, -1), ...(nbHour(now) >= s.noFileRedHour ? [today] : [])];
  const truckNotUsed: JcResult["truckNotUsed"] = [];
  for (const date of days) {
    for (const t of gpsTrucks) {
      if (input.lines.some((l) => l.truck_id === t.id && l.date === date)) continue;
      const d = input.daily.find((x) => x.truck_id === t.id && x.date === date);
      if (!d || d.km >= s.parkedMaxKm) continue;
      const out = jobs.some(
        (j) => j.truck_id === t.id && ms(j.started_at) < nbAt(date, 24) && (!j.ended_at || ms(j.ended_at) > nbAt(date, 0)),
      );
      if (!out) truckNotUsed.push({ truck_id: t.id, plate: t.plate, base_id: t.base_id, date, km: d.km });
    }
  }

  // Slip on the shift report that no Ethos delivery note carries (checked once the note is due)
  const slips = new Set(input.notes.flatMap((n) => n.slips));
  const slipNotInEthos = input.tripLines
    .filter((t) => t.dn && t.date <= shiftDate(today, -(s.noteDueDays + 1)))
    .filter((t) => {
      const nums = slipNumbers(t.dn);
      return nums.length > 0 && !nums.some((n) => slips.has(n));
    })
    .map((t) => ({ id: t.id, plate: t.plate, date: t.date, shift: t.shift, dn: t.dn! }));

  // Client delay: longer at the customer than the client's free hours
  const clientDelay = input.waiting.filter((w) => w.over > 0).sort((a, b) => b.over - a.over);

  // Job Files
  const activeSince = now - s.activeFileDays * 86400_000;
  const fileLines = new Map<string, JcLine[]>();
  for (const l of input.lines) if (l.job_file) fileLines.set(l.job_file, [...(fileLines.get(l.job_file) ?? []), l]);
  const fileNotes = new Map<string, JcNote[]>();
  for (const n of input.notes) if (n.so_name && n.docstatus === 1) fileNotes.set(n.so_name, [...(fileNotes.get(n.so_name) ?? []), n]);
  const files: ActiveFile[] = input.orders.filter(isOpenOrder).map((o) => {
    const ls = fileLines.get(o.name) ?? [];
    const ns = fileNotes.get(o.name) ?? [];
    const lastAt = Math.max(
      ...ls.map((l) => nbAt(l.date, 24)),
      ...ns.map((n) => nbAt(n.posting_date, 24)),
      -Infinity,
    );
    return {
      ...o,
      trucks: [...new Set(ls.filter((l) => l.date === today).map((l) => plate(l.truck_id)))].sort(),
      last_truck_at: Number.isFinite(lastAt) ? iso(lastAt) : null,
      notes: ns.length,
      qty: quantities(o.items),
    };
  });
  const isActive = (f: ActiveFile) =>
    (f.created_at != null && ms(f.created_at) >= activeSince) ||
    (fileNotes.get(f.name) ?? []).some((n) => nbAt(n.posting_date, 24) >= activeSince);
  const activeFiles = files.filter(isActive).sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""));
  const oldFiles = files.filter((f) => !isActive(f)).sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? ""));
  const fileNoTruck = activeFiles.filter((f) => {
    const last = Math.max(f.last_truck_at ? ms(f.last_truck_at) : -Infinity, f.created_at ? ms(f.created_at) : -Infinity);
    return now - last >= s.fileNoTruckHours * 3600_000;
  });

  // Delivered, not invoiced: from 1/12 by Job File; older ones in their own list
  const due = input.unbilled.filter((n) => isUnbilled(n, today, s));
  const unbilled = groupUnbilled(due.filter((n) => n.posting_date >= s.unbilledFrom));
  const unbilledOld = groupUnbilled(due.filter((n) => n.posting_date < s.unbilledFrom));

  // Allocated today without GPS: can't be checked, never "not moved"
  const noGps = input.lines
    .filter((l) => l.date === today && truckById.get(l.truck_id) && !truckById.get(l.truck_id)!.gps)
    .map((l) => ({ truck_id: l.truck_id, plate: plate(l.truck_id), base_id: truckById.get(l.truck_id)!.base_id, job_file: l.job_file }));

  const counted = { unauthorised, noJobFile, wrongJobFile, noDeliveryNote, clientDelay, truckNotUsed, fileNoTruck, slipNotInEthos, unbilled };
  const count = countToCheck(counted);

  return {
    jobs: shown,
    unauthorised,
    noJobFile,
    wrongJobFile,
    noDeliveryNote,
    truckNotUsed,
    slipNotInEthos,
    clientDelay,
    activeFiles,
    fileNoTruck,
    oldFiles,
    unbilled,
    unbilledOld,
    noGps,
    count,
  };
}
