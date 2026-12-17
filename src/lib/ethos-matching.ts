// Ethos matching preview (read-only): links Ethos delivery notes and trips to allocation lines.
// Same rules as the 08/12–17/12 dry run. Nothing is saved; GPS is support only and never makes a match.

export type Level = "sure" | "suggested" | "check" | "no allocation" | "cancelled, unmatched";
export type UnitLevel = "sure" | "suggested" | "check" | "no match" | "left out";
export const LEVELS: Level[] = ["sure", "suggested", "check", "no allocation", "cancelled, unmatched"];
export const UNIT_LEVELS: UnitLevel[] = ["sure", "suggested", "check", "no match", "left out"];
export const EXCLUDED_JOB_TYPES = new Set(["Standby", "Yard / Workshop"]);

export type MTruck = { id: string; plate: string; base_id: string | null; wialon_unit_id: string | null };
export type MLine = {
  id: string; truck_id: string; date: string; job_id: string; base_id: string | null; slot: string | null; job_file: string | null;
  cancelled: boolean; job_type: string | null; shunting: boolean; client: string | null;
  from: string | null; to: string | null; from_geo: number | null; to_geo: number | null;
};
export type MNote = {
  name: string; docstatus: number; status: string | null; so_name: string | null; plate: string | null; truck_id: string | null;
  customer_name: string | null; consignee: string | null; posting_date: string; slips: string[] | null; is_return: boolean; per_billed: number | null;
};
export type MTrip = {
  name: string; docstatus: number; status: string | null; so_name: string | null; dn_name: string | null; plate: string | null;
  truck_id: string | null; departure_time: string; slips: string[] | null;
};
export type MSlip = { truck_id: string; date: string; dn_or_gate_pass: string; allocation_truck_id: string | null };
export type MVisit = { truck_id: string; geofence_id: number; geofence_name: string; site_type: string | null; arrived_at: string; left_at: string; ongoing: boolean };
export type MatchInput = { from: string; to: string; now: Date; trucks: MTruck[]; lines: MLine[]; notes: MNote[]; trips: MTrip[]; slips: MSlip[]; visits: MVisit[] };

export type Unit = {
  key: string; truck_id: string; plate: string; date: string; job_id: string; base: string; jobType: string; shunting: boolean;
  slots: string[]; lineIds: string[]; jobFiles: string[]; client: string | null; from: string | null; to: string | null;
  toGeo: number | null; fromGeo: number | null;
};
type Result = { level: Level; method: string; reason: string; unit: Unit | null };
export type RecordMatch = {
  kind: "note" | "trip"; name: string; date: string; plate: string; base: string; jobType: string; shunting: boolean;
  ethosStatus: string; jobFile: string; ethosClient: string; level: Level; oldLevel: Level; method: string; reason: string;
  line: { date: string; shifts: string; jobFile: string; client: string; route: string } | null; gps: string;
};
export type UnitMatch = {
  date: string; plate: string; base: string; jobType: string; shunting: boolean; shifts: string; jobFile: string; client: string;
  route: string; level: UnitLevel; oldLevel: UnitLevel; notes: string[];
};
export type MatchResult = { notes: RecordMatch[]; trips: RecordMatch[]; units: UnitMatch[] };

export const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const nairobiDate = (iso: string) => new Date(Date.parse(iso) + 3 * 3600e3).toISOString().slice(0, 10);
export const slipKey = (s: string) => s.replace(/[^0-9a-z]/gi, "").replace(/^0+/, "").toLowerCase();
const STOP = new Set(["the", "ltd", "limited", "co", "company", "kenya", "ke", "epz", "and"]);
export const firstWord = (s: string | null | undefined) =>
  (s ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w))[0] ?? "";
const isAutoports = (s: string | null | undefined) => /^auto\s*ports?/i.test((s ?? "").trim());

/** The client on a note: the consignee, or the customer when it is blank (Autoports as customer is not the client). */
export function ethosClient(n: Pick<MNote, "consignee" | "customer_name">): string {
  if (n.consignee && n.consignee.trim()) return n.consignee;
  return isAutoports(n.customer_name) ? "" : (n.customer_name ?? "");
}

const RANK: Record<string, number> = { sure: 0, suggested: 1, check: 2 };

export function matchEthos(inp: MatchInput): MatchResult {
  const truckById = new Map(inp.trucks.map((t) => [t.id, t]));
  const plateOf = (id: string | null) => (id && truckById.get(id)?.plate) || "?";

  // truck-day-jobs: one per truck, date and job (several shift lines of the same job collapse); cancelled jobs left out
  const units = new Map<string, Unit>();
  for (const l of inp.lines) {
    if (l.cancelled) continue;
    const key = `${l.truck_id}|${l.date}|${l.job_id}`;
    const u = units.get(key) ?? {
      key, truck_id: l.truck_id, plate: plateOf(l.truck_id), date: l.date, job_id: l.job_id, base: l.base_id ?? "?",
      jobType: l.job_type ?? "(none)", shunting: l.shunting, slots: [], lineIds: [], jobFiles: [], client: l.client,
      from: l.from, to: l.to, toGeo: l.to_geo, fromGeo: l.from_geo,
    };
    u.slots.push(l.slot ?? "day");
    u.lineIds.push(l.id);
    if (l.job_file && !u.jobFiles.includes(l.job_file)) u.jobFiles.push(l.job_file);
    units.set(key, u);
  }
  const byTruckDate = new Map<string, Unit[]>();
  for (const u of units.values()) byTruckDate.set(`${u.truck_id}|${u.date}`, [...(byTruckDate.get(`${u.truck_id}|${u.date}`) ?? []), u]);
  const unitsOn = (truck: string, date: string) => byTruckDate.get(`${truck}|${date}`) ?? [];
  const unitByLine = new Map<string, Unit>();
  for (const u of units.values()) for (const id of u.lineIds) unitByLine.set(id, u);
  const liveLines = inp.lines.filter((l) => !l.cancelled);
  const rawLinesIn = (truck: string, from: string, to: string) => liveLines.filter((l) => l.truck_id === truck && l.date >= from && l.date <= to);

  // GPS support: a visit to the job's To or From place, else any customer site, from the line date to the record date + 1
  const visitsByTruck = new Map<string, MVisit[]>();
  for (const v of inp.visits) visitsByTruck.set(v.truck_id, [...(visitsByTruck.get(v.truck_id) ?? []), v]);
  const now = inp.now.getTime();
  function gps(u: Unit, recDate: string): string {
    if (!truckById.get(u.truck_id)?.wialon_unit_id) return "GPS not checked";
    const from = Date.parse(u.date + "T00:00:00+03:00"), to = Date.parse(addDays(recDate, 2) + "T00:00:00+03:00");
    const vs = (visitsByTruck.get(u.truck_id) ?? []).filter((v) => {
      const seen = Date.parse(v.left_at);
      const end = v.ongoing && now - seen <= 3 * 3600e3 ? now : seen;
      return Date.parse(v.arrived_at) < to && end > from;
    });
    const geos = [u.toGeo, u.fromGeo].filter((x): x is number => x != null).map(Number);
    const hit = vs.find((v) => geos.includes(Number(v.geofence_id)));
    if (hit) return `visited ${hit.geofence_name}`;
    const cust = vs.find((v) => v.site_type === "customer");
    if (cust) return `customer site: ${cust.geofence_name}`;
    return geos.length ? "no visit to the job's site" : "no site set on the job";
  }

  const agrees = (u: Unit, n: Pick<MNote, "consignee" | "customer_name">) => {
    const w = firstWord(ethosClient(n));
    return { client: !!w && firstWord(u.client) === w, route: !!w && (firstWord(u.to) === w || firstWord(u.from) === w) };
  };

  const slipsByTruck = new Map<string, MSlip[]>();
  for (const s of inp.slips) slipsByTruck.set(s.truck_id, [...(slipsByTruck.get(s.truck_id) ?? []), s]);

  type In = { truck_id: string | null; date: string; so: string | null; slips: string[]; cancelled: boolean; party: Pick<MNote, "consignee" | "customer_name"> };
  function classify(n: In, rule: "old" | "new"): Result {
    const out = (r: Result): Result =>
      n.cancelled && r.unit ? { ...r, level: "check", reason: `cancelled in Ethos (${r.reason})` } : n.cancelled ? { ...r, level: "cancelled, unmatched" } : r;
    if (!n.truck_id) return out({ level: "no allocation", method: "-", reason: "no truck we know on the record", unit: null });
    // 1. same truck + same slip number, within 3 days
    const keys = new Set(n.slips.map(slipKey).filter(Boolean));
    const s = (slipsByTruck.get(n.truck_id) ?? []).find(
      (x) => keys.has(slipKey(x.dn_or_gate_pass)) && Math.abs(Date.parse(x.date) - Date.parse(n.date)) <= 3 * 864e5 && x.allocation_truck_id && unitByLine.get(x.allocation_truck_id),
    );
    if (s) return out({ level: "sure", method: "slip number", reason: `slip ${s.dn_or_gate_pass} on the shift report`, unit: unitByLine.get(s.allocation_truck_id!)! });
    // 2. same truck + same job file
    if (n.so) {
      if (rule === "old") {
        const cand = rawLinesIn(n.truck_id, addDays(n.date, -2), n.date);
        const same = cand.filter((l) => l.job_file === n.so);
        if (same.length && cand.length === 1) return out({ level: "sure", method: "job file", reason: "only line in 0–2 days, same job file", unit: unitByLine.get(same[0].id)! });
        if (same.length) return out({ level: "check", method: "job file", reason: `${cand.length} possible lines in 0–2 days`, unit: unitByLine.get(same[same.length - 1].id)! });
      } else {
        for (const d of [0, -1, -2].map((k) => addDays(n.date, k))) {
          const hit = unitsOn(n.truck_id, d).filter((u) => u.jobFiles.includes(n.so!));
          if (!hit.length) continue;
          if (new Set(hit.map((u) => u.client)).size > 1)
            return out({ level: "check", method: "job file", reason: "same job file on two jobs with different clients that day", unit: hit[0] });
          return out({ level: "sure", method: "job file", reason: d === n.date ? "same job file, same day" : "same job file, latest earlier line", unit: hit[0] });
        }
      }
    }
    // 3. same truck and dates: the record's own date, else the latest earlier date within 2 days
    let chosen: Unit[] = [];
    for (const d of [0, -1, -2].map((k) => addDays(n.date, k))) {
      chosen = unitsOn(n.truck_id, d);
      if (chosen.length) break;
    }
    if (!chosen.length) return out({ level: "no allocation", method: "-", reason: "no allocation line for the truck in 0–2 days", unit: null });
    const blank = chosen.filter((u) => !u.jobFiles.length);
    const other = chosen.filter((u) => u.jobFiles.length && !u.jobFiles.includes(n.so ?? ""));
    if (!n.so) return out({ level: "check", method: "truck + date", reason: "no job file in Ethos", unit: chosen[0] });
    if (!blank.length) return out({ level: "check", method: "truck + date", reason: `the line has a different job file (${other[0].jobFiles.join(", ")})`, unit: other[0] });
    if (blank.length === 1) {
      const a = agrees(blank[0], n.party);
      return out({ level: "suggested", method: "truck + date", reason: `one possible line: suggest ${n.so}${a.client ? "; client agrees" : a.route ? "; route agrees" : ""}`, unit: blank[0] });
    }
    const agreeing = blank.filter((u) => { const a = agrees(u, n.party); return a.client || a.route; });
    if (agreeing.length === 1) return out({ level: "suggested", method: "truck + date + client", reason: `${blank.length} possible lines, client or route picks one`, unit: agreeing[0] });
    return out({ level: "check", method: "truck + date", reason: `${blank.length} possible lines`, unit: blank[0] });
  }

  const view = (kind: "note" | "trip", r: { name: string; date: string; truck_id: string | null; plate: string | null; status: string | null; so: string | null; client: string }, x: { old: Result; new: Result }): RecordMatch => {
    const u = x.new.unit;
    return {
      kind, name: r.name, date: r.date, plate: r.plate ?? plateOf(r.truck_id), base: u?.base ?? (r.truck_id ? truckById.get(r.truck_id)?.base_id : null) ?? "?",
      jobType: u?.jobType ?? "(no line)", shunting: !!u?.shunting, ethosStatus: r.status ?? "", jobFile: r.so ?? "", ethosClient: r.client,
      level: x.new.level, oldLevel: x.old.level, method: x.new.method, reason: x.new.reason,
      line: u ? { date: u.date, shifts: u.slots.join(" "), jobFile: u.jobFiles.join(" "), client: u.client ?? "", route: `${u.from ?? "?"} → ${u.to ?? "?"}` } : null,
      gps: u ? gps(u, r.date) : "",
    };
  };

  const inRange = (d: string) => d >= inp.from && d <= inp.to;
  const noteRes = new Map<string, { old: Result; new: Result }>();
  const noteUnits: { old: Result; new: Result; name: string }[] = [];
  const notes: RecordMatch[] = [];
  for (const n of inp.notes) {
    if (n.is_return || !inRange(n.posting_date)) continue;
    const i: In = { truck_id: n.truck_id, date: n.posting_date, so: n.so_name, slips: n.slips ?? [], cancelled: n.docstatus === 2, party: n };
    const x = { old: classify(i, "old"), new: classify(i, "new") };
    noteRes.set(n.name, x);
    noteUnits.push({ ...x, name: n.name });
    notes.push(view("note", { name: n.name, date: n.posting_date, truck_id: n.truck_id, plate: n.plate, status: n.status, so: n.so_name, client: ethosClient(n) }, x));
  }
  const noteByName = new Map(inp.notes.map((n) => [n.name, n]));
  const trips: RecordMatch[] = [];
  for (const t of inp.trips) {
    const date = nairobiDate(t.departure_time);
    if (!inRange(date)) continue;
    const cancelled = t.docstatus === 2;
    const via = t.dn_name ? noteRes.get(t.dn_name) : undefined;
    const note = t.dn_name ? noteByName.get(t.dn_name) : undefined;
    let x: { old: Result; new: Result };
    if (via) {
      const f = (r: Result): Result =>
        cancelled && note?.docstatus === 1 ? { ...r, level: "check", reason: "trip cancelled, its delivery note is active" } : { ...r, method: `via note ${t.dn_name}` };
      x = { old: f(via.old), new: f(via.new) };
    } else {
      const i: In = { truck_id: t.truck_id, date, so: t.so_name, slips: t.slips ?? [], cancelled, party: { consignee: null, customer_name: null } };
      x = { old: classify(i, "old"), new: classify(i, "new") };
    }
    trips.push(view("trip", { name: t.name, date, truck_id: t.truck_id, plate: t.plate, status: t.status, so: t.so_name, client: note ? ethosClient(note) : "" }, x));
  }

  // allocation side: each truck-day-job gets the best level of the notes linked to it
  const best = (which: "old" | "new") => {
    const m = new Map<string, UnitLevel>();
    for (const r of noteUnits) {
      const x = r[which];
      if (!x.unit || !(x.level in RANK)) continue;
      const cur = m.get(x.unit.key);
      if (!cur || RANK[x.level] < RANK[cur]) m.set(x.unit.key, x.level as UnitLevel);
    }
    return m;
  };
  const bestOld = best("old"), bestNew = best("new");
  const unitRows: UnitMatch[] = [...units.values()]
    .filter((u) => inRange(u.date))
    .map((u) => {
      const out = EXCLUDED_JOB_TYPES.has(u.jobType);
      return {
        date: u.date, plate: u.plate, base: u.base, jobType: u.jobType, shunting: u.shunting, shifts: u.slots.join(" "), jobFile: u.jobFiles.join(" "),
        client: u.client ?? "", route: `${u.from ?? "?"} → ${u.to ?? "?"}`,
        level: out ? "left out" : (bestNew.get(u.key) ?? "no match"), oldLevel: out ? "left out" : (bestOld.get(u.key) ?? "no match"),
        notes: noteUnits.filter((r) => r.new.unit?.key === u.key).map((r) => r.name),
      };
    });
  const byDate = <T extends { date: string; plate: string }>(a: T, b: T) => a.date.localeCompare(b.date) || a.plate.localeCompare(b.plate);
  return { notes: notes.sort(byDate), trips: trips.sort(byDate), units: unitRows.sort(byDate) };
}

/** Counts per base and work kind (shunting / other), new and old rule side by side. */
export function countBy<T extends { base: string; shunting: boolean; level: string; oldLevel: string }>(rows: T[], levels: readonly string[]) {
  const key = (r: T) => `${r.base}|${r.shunting ? "Shunting" : "Other work"}`;
  const groups = new Map<string, { base: string; kind: string; now: Record<string, number>; old: Record<string, number>; total: number }>();
  for (const r of rows) {
    const k = key(r);
    const g = groups.get(k) ?? { base: r.base, kind: r.shunting ? "Shunting" : "Other work", now: Object.fromEntries(levels.map((l) => [l, 0])), old: Object.fromEntries(levels.map((l) => [l, 0])), total: 0 };
    g.now[r.level] = (g.now[r.level] ?? 0) + 1;
    g.old[r.oldLevel] = (g.old[r.oldLevel] ?? 0) + 1;
    g.total++;
    groups.set(k, g);
  }
  return [...groups.values()].sort((a, b) => a.base.localeCompare(b.base) || a.kind.localeCompare(b.kind));
}
