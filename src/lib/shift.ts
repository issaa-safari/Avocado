// Shift report helpers shared by the screen and the tests. The database
// (public.save_trip_lines) applies the same rules; this is only for showing
// the right numbers while typing.
import { TIME_ZONE, addDays, formatDate, todayISO } from "./dates";
import type { NilReason } from "./allocation-changes";

// Mombasa works three shifts: 1st 06:00-15:00, 2nd 15:30-23:00, 3rd 23:00-05:30.
// (The database still accepts the old Day / Night shifts; the app no longer offers them.)
export const SHIFTS = ["1st", "2nd", "3rd"] as const;
export type Shift = (typeof SHIFTS)[number];
export type UnitType = "containers" | "coils" | "bags";

export const isShift = (s: unknown): s is Shift => typeof s === "string" && (SHIFTS as readonly string[]).includes(s);

/** Bases without shifts (Nairobi, Naivasha) have one shift report for the whole day: shift "Day". */
export const WHOLE_DAY = "Day" as const;
export type ReportShift = Shift | typeof WHOLE_DAY;
export const isReportShift = (s: unknown): s is ReportShift => isShift(s) || s === WHOLE_DAY;
/** The shifts a base reports. */
export const shiftsFor = (hasShifts: boolean): readonly ReportShift[] => (hasShifts ? SHIFTS : [WHOLE_DAY]);
/** "1st shift", "Whole day" */
export const shiftName = (s: string | null | undefined): string => (s === WHOLE_DAY ? "Whole day" : `${s} shift`);

/** Hour of the day (0-23) in Nairobi. */
export function nairobiHour(now: Date = new Date()): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, hour: "2-digit", hourCycle: "h23" }).format(now));
}

/**
 * The shift whose report is usually being typed: the one that ended last.
 * Before 10:00 that is last night's 3rd shift (rule 7: it belongs to yesterday),
 * until 19:00 today's 1st, then today's 2nd.
 */
export function defaultShift(now: Date = new Date()): { date: string; shift: Shift } {
  const today = todayISO(now);
  const h = nairobiHour(now);
  if (h < 10) return { date: addDays(today, -1), shift: "3rd" };
  return { date: today, shift: h < 19 ? "1st" : "2nd" };
}

/**
 * The 3rd shift (23:00 - 05:30) runs past midnight.
 * Its report belongs to the day the shift started (rule 7).
 */
export const OVERNIGHT_SHIFTS: readonly Shift[] = ["3rd"];
export const isOvernight = (s: ReportShift) => (OVERNIGHT_SHIFTS as readonly string[]).includes(s);

/**
 * Which allocation: the whole day's, or one shift's. Mombasa may allocate once for the day, or
 * again before each shift (allocation -> shift report -> allocation -> shift report).
 */
export const SLOTS = ["day", "1st", "2nd", "3rd"] as const;
export type Slot = (typeof SLOTS)[number];
export const isSlot = (s: unknown): s is Slot => typeof s === "string" && (SLOTS as readonly string[]).includes(s);
export const slotLabel = (s: Slot) => (s === "day" ? "Whole day" : `${s} shift`);
const slotRank = (s: string) => (SLOTS as readonly string[]).indexOf(s);

/**
 * The allocation a shift report works to (same as app.effective_slot): the shift's own
 * allocation, else the whole day's, else the latest earlier shift's. `live` = slots of
 * that day that have a job that isn't cancelled.
 */
export function effectiveSlot(live: Iterable<string>, shift: ReportShift): Slot {
  const have = new Set(live);
  if (shift === WHOLE_DAY) return "day";
  if (have.has(shift)) return shift;
  if (have.has("day")) return "day";
  const earlier = SHIFTS.filter((s) => have.has(s) && slotRank(s) < slotRank(shift));
  return earlier.length ? earlier[earlier.length - 1] : "day";
}

/** Has the overnight shift of `date` started? (Same as app.night_shift_started: from 12:00 that day.) */
export function nightShiftStarted(date: string, now: Date = new Date()): boolean {
  const today = todayISO(now);
  return date < today || (date === today && nairobiHour(now) >= 12);
}

/** Fertilizer: loads for a number of bags (one load is 560-640 bags; 1120 / 1280 bags = 2). */
export function loadsForBags(bags: number | null | undefined): number {
  if (!bags || bags <= 0) return 0;
  return Math.max(1, Math.round(bags / 600));
}

/**
 * Bag counts per load vary, so loads from bags are only a guess. Ask the clerk to
 * check when the bags per load are far from the usual 560-640.
 */
export function bagsPerLoadWarning(bags: number | null, loads: number | null): string | null {
  if (!bags || !loads || bags <= 0 || loads <= 0) return null;
  const per = Math.round(bags / loads);
  return per < 500 || per > 700 ? `That is ${per} bags per load. Check the loads with the gate passes.` : null;
}

export const UNIT_LABEL: Record<UnitType, string> = { containers: "Containers", coils: "Coils", bags: "Bags" };

/** Rule 8: trips and units as the database will store them. */
export function tripsAndUnits(
  unitType: UnitType | null,
  trips: number | null,
  units: number | null,
): { trips: number; units: number | null } {
  switch (unitType) {
    case "containers": {
      const n = units ?? trips ?? 0;
      return { trips: n, units: n };
    }
    case "bags":
      return { trips: trips ?? loadsForBags(units), units };
    default:
      return { trips: trips ?? 0, units };
  }
}

/** A trip line being edited. Numbers are kept as typed text. */
export type TripLineDraft = {
  key: string;
  id?: string;
  unit_type: UnitType | null;
  trips: string;
  /** true once the clerk typed trips for bags (otherwise loads are worked out from bags) */
  tripsTyped?: boolean;
  units: string;
  container_no: string;
  dn_or_gate_pass: string;
  weight_t: string;
  remarks: string;
  /** why the truck didn't work (NIL lines) */
  nil_reason?: NilReason | "";
  /** still on the road at the end of the shift: counts 0 until it arrives */
  on_road?: boolean;
  /** arrived here from an earlier shift ("left 09/12 1st shift") */
  arrivedFrom?: string | null;
};

export type TripLinePayload = {
  id?: string;
  trips: number | null;
  units: number | null;
  unit_type: UnitType | null;
  container_no: string;
  dn_or_gate_pass: string;
  weight_t: number | null;
  remarks: string;
  nil_reason: NilReason | null;
  on_road: boolean;
};

export type TripSavePayload = {
  date: string;
  base_id: string;
  shift: ReportShift;
  truck_id: string;
  confirm_containers: string[];
  lines: TripLinePayload[];
};

export type TripSaveError = {
  line?: number;
  field?: string;
  code: string;
  message: string;
  can_confirm?: boolean;
  container?: string;
};

export type SavedTripLine = {
  id: string;
  trips: number;
  units: number | null;
  unit_type: UnitType | null;
  container_no: string | null;
  dn_or_gate_pass: string | null;
  weight_t: number | null;
  remarks: string | null;
  nil_reason: NilReason | null;
  allocation_truck_id: string | null;
  /** on the road: trips / units / weight above are 0 / null, the real ones are in road_* */
  on_road: boolean;
  road_trips: number | null;
  road_units: number | null;
  road_weight_t: number | null;
  started_date: string | null;
  started_shift: string | null;
  arrived_at: string | null;
};

/** A trip on the road from an earlier shift (public.road_trips). */
export type RoadTrip = {
  id: string;
  truck_id: string;
  plate: string;
  started_date: string;
  started_shift: string;
  trips: number | null;
  units: number | null;
  unit_type: UnitType | null;
  container_no: string | null;
  dn_or_gate_pass: string | null;
  weight_t: number | null;
  remarks: string | null;
  client: string | null;
  /** set when it has since arrived in a later shift ("10/12/2026 2nd shift") */
  arrived_in?: string | null;
};

/** Order of shifts: 1st, 2nd, 3rd of a day, then the next day's 1st (same as app.shift_key). */
export function shiftKey(date: string, shift: string): number {
  const days = Math.round(Date.parse(`${date}T00:00:00Z`) / 86400_000);
  const rank: Record<string, number> = { "1st": 1, Day: 1, "2nd": 2, "3rd": 3, Night: 3 };
  return days * 10 + (rank[shift] ?? 0);
}

export type TripSaveResult =
  | { ok: true; trips: number; units: number | null; on_allocation: boolean; lines: SavedTripLine[] }
  | { ok: false; errors: TripSaveError[] };

export const TRIP_LINE_COLUMNS =
  "id, truck_id, trips, units, unit_type, container_no, dn_or_gate_pass, weight_t, remarks, nil_reason, allocation_truck_id, created_at, on_road, road_trips, road_units, road_weight_t, started_date, started_shift, arrived_at";

/** Numbers from the database come as strings: make them numbers. */
export function savedLine(x: Record<string, unknown>): SavedTripLine {
  const n = (v: unknown) => (v == null ? null : Number(v));
  return { ...x, units: n(x.units), weight_t: n(x.weight_t), road_units: n(x.road_units), road_weight_t: n(x.road_weight_t) } as SavedTripLine;
}

let seq = 0;
export const newLineKey = () => `n${Date.now().toString(36)}${(seq++).toString(36)}`;

export function emptyTripLine(unitType: UnitType | null, trips = ""): TripLineDraft {
  return { key: newLineKey(), unit_type: unitType, trips, units: "", container_no: "", dn_or_gate_pass: "", weight_t: "", remarks: "" };
}

export function draftFromSaved(l: SavedTripLine): TripLineDraft {
  const road = !!l.on_road;
  const trips = road ? l.road_trips : l.trips;
  const units = road ? l.road_units : l.units;
  const weight = road ? l.road_weight_t : l.weight_t;
  return {
    key: l.id,
    id: l.id,
    unit_type: l.unit_type,
    trips: String(trips ?? 0),
    tripsTyped: true,
    units: units == null ? "" : String(units),
    container_no: l.container_no ?? "",
    dn_or_gate_pass: l.dn_or_gate_pass ?? "",
    weight_t: weight == null ? "" : String(weight),
    remarks: l.remarks ?? "",
    nil_reason: l.nil_reason ?? "",
    on_road: road,
    arrivedFrom: l.arrived_at && l.started_date && l.started_shift ? `${formatDate(l.started_date)} ${l.started_shift} shift` : null,
  };
}

/** "3", " 3 ", "3,5" -> number; "" -> null; junk -> NaN (the server refuses it). */
export function parseNum(s: string): number | null {
  const t = s.trim().replace(",", ".");
  if (!t) return null;
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
}

export function linePayload(d: TripLineDraft): TripLinePayload {
  const units = parseNum(d.units);
  let trips = parseNum(d.trips);
  if (d.unit_type === "bags" && !d.tripsTyped) trips = null; // the database works out loads
  return {
    ...(d.id ? { id: d.id } : {}),
    trips: Number.isNaN(trips) ? -1 : trips,
    units: Number.isNaN(units) ? -1 : units,
    unit_type: d.unit_type,
    container_no: d.container_no.trim(),
    dn_or_gate_pass: d.dn_or_gate_pass.trim(),
    weight_t: (() => {
      const w = parseNum(d.weight_t);
      return Number.isNaN(w) ? -1 : w;
    })(),
    remarks: d.remarks.trim(),
    nil_reason: d.on_road ? null : d.nil_reason || null,
    on_road: !!d.on_road,
  };
}

/** A line with 0 trips (with or without units, not on the road): needs a NIL reason, e.g. Loading or Offloading. */
export function isNilLine(d: TripLineDraft): boolean {
  if (d.on_road) return false;
  const p = linePayload(d);
  const t = tripsAndUnits(d.unit_type, p.trips != null && p.trips >= 0 ? p.trips : null, p.units != null && p.units >= 0 ? p.units : null);
  return t.trips === 0 && (p.trips === 0 || p.units === 0);
}

/** Totals for a truck's lines while typing (rule 8). */
export function totals(lines: TripLineDraft[]): { trips: number; units: number; unitType: UnitType | null } {
  let trips = 0;
  let units = 0;
  let unitType: UnitType | null = null;
  for (const l of lines) {
    if (l.on_road) continue; // counts when it arrives
    const p = linePayload(l);
    const t = tripsAndUnits(l.unit_type, p.trips != null && p.trips >= 0 ? p.trips : null, p.units != null && p.units >= 0 ? p.units : null);
    trips += t.trips;
    units += t.units ?? 0;
    unitType ??= l.unit_type;
  }
  return { trips, units, unitType };
}

/** "3 trips · 3 containers", "NIL", "1 trip · 4 coils" */
export function summaryText(trips: number, units: number | null, unitType: UnitType | null): string {
  if (trips === 0 && !units) return "NIL";
  const t = `${trips} trip${trips === 1 ? "" : "s"}`;
  if (!unitType || unitType === "containers" || !units) return unitType === "containers" && units ? `${t} · ${units} container${units === 1 ? "" : "s"}` : t;
  return `${t} · ${units} ${unitType === "coils" ? (units === 1 ? "coil" : "coils") : "bags"}`;
}
