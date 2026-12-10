// Shift report helpers shared by the screen and the tests. The database
// (public.save_trip_lines) applies the same rules; this is only for showing
// the right numbers while typing.
import { TIME_ZONE, addDays, todayISO } from "./dates";
import type { NilReason } from "./allocation-changes";

// Mombasa works three shifts: 1st 06:00-15:00, 2nd 15:30-23:00, 3rd 23:00-05:30.
// (The database still accepts the old Day / Night shifts; the app no longer offers them.)
export const SHIFTS = ["1st", "2nd", "3rd"] as const;
export type Shift = (typeof SHIFTS)[number];
export type UnitType = "containers" | "coils" | "bags";

export const isShift = (s: unknown): s is Shift => typeof s === "string" && (SHIFTS as readonly string[]).includes(s);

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
export const isOvernight = (s: Shift) => OVERNIGHT_SHIFTS.includes(s);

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
export function effectiveSlot(live: Iterable<string>, shift: Shift): Slot {
  const have = new Set(live);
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
};

export type TripSavePayload = {
  date: string;
  base_id: string;
  shift: Shift;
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
};

export type TripSaveResult =
  | { ok: true; trips: number; units: number | null; on_allocation: boolean; lines: SavedTripLine[] }
  | { ok: false; errors: TripSaveError[] };

export const TRIP_LINE_COLUMNS =
  "id, truck_id, trips, units, unit_type, container_no, dn_or_gate_pass, weight_t, remarks, nil_reason, allocation_truck_id, created_at";

let seq = 0;
export const newLineKey = () => `n${Date.now().toString(36)}${(seq++).toString(36)}`;

export function emptyTripLine(unitType: UnitType | null, trips = ""): TripLineDraft {
  return { key: newLineKey(), unit_type: unitType, trips, units: "", container_no: "", dn_or_gate_pass: "", weight_t: "", remarks: "" };
}

export function draftFromSaved(l: SavedTripLine): TripLineDraft {
  return {
    key: l.id,
    id: l.id,
    unit_type: l.unit_type,
    trips: String(l.trips),
    tripsTyped: true,
    units: l.units == null ? "" : String(l.units),
    container_no: l.container_no ?? "",
    dn_or_gate_pass: l.dn_or_gate_pass ?? "",
    weight_t: l.weight_t == null ? "" : String(l.weight_t),
    remarks: l.remarks ?? "",
    nil_reason: l.nil_reason ?? "",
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
    nil_reason: d.nil_reason || null,
  };
}

/** A line with no trips and no units: the truck didn't work (needs a NIL reason). */
export function isNilLine(d: TripLineDraft): boolean {
  const p = linePayload(d);
  const t = tripsAndUnits(d.unit_type, p.trips != null && p.trips >= 0 ? p.trips : null, p.units != null && p.units >= 0 ? p.units : null);
  return t.trips === 0 && !t.units && (p.trips === 0 || p.units === 0);
}

/** Totals for a truck's lines while typing (rule 8). */
export function totals(lines: TripLineDraft[]): { trips: number; units: number; unitType: UnitType | null } {
  let trips = 0;
  let units = 0;
  let unitType: UnitType | null = null;
  for (const l of lines) {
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
