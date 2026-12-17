// Dashboard helpers shared by the screen and the tests.
import { addDays } from "./dates";

export const FLAGS = ["no_shift_report", "allocated_zero_trips", "trips_not_allocated", "moving_unallocated", "on_road", "idle"] as const;
export type Flag = (typeof FLAGS)[number];
export const isFlag = (s: unknown): s is Flag => typeof s === "string" && (FLAGS as readonly string[]).includes(s);

export const FLAG_LABEL: Record<Flag, string> = {
  no_shift_report: "No shift report",
  allocated_zero_trips: "Allocated, 0 trips",
  trips_not_allocated: "Trips but not allocated",
  moving_unallocated: "Moving, not allocated",
  on_road: "On the road",
  idle: "Idle 2+ days",
};

export const FLAG_HELP: Record<Flag, string> = {
  no_shift_report: "On a shunting job but no shift report line for the day.",
  allocated_zero_trips: "On the allocation, reported NIL.",
  trips_not_allocated: "Trips reported, but the truck was not on the allocation.",
  moving_unallocated: "Not on the allocation, but GPS shows it drove over 20 km that day (not on the road).",
  on_road: "A trip that hadn't reached its destination by the end of the day (counts when it arrives).",
  idle: "No allocation, no trips and 20 km or less by GPS, for 2 days or more.",
};

/** One row of public.fleet_status. */
export type FleetRow = {
  truck_id: string;
  plate: string;
  truck_base_id: string | null;
  alloc_base_id: string | null;
  ownership: "own" | "hired";
  job_id: string | null;
  job_type: string | null;
  is_shunting: boolean;
  client: string | null;
  vessel: string | null;
  from_place: string | null;
  to_place: string | null;
  status: string | null;
  driver: string | null;
  trailer: string | null;
  trips: number;
  units: number | null;
  unit_type: "containers" | "coils" | "bags" | null;
  report_lines: number;
  shifts: string[];
  last_active: string | null;
  idle_days: number | null;
  flags: Flag[];
};

export type TrendDay = { date: string; trips: number; allocated: number; working: number; replaced: number; idle: number };
export type Trends = {
  days: TrendDay[];
  trucks: { plate: string; trips: number; days: number }[];
  clients: { client: string; trips: number }[];
};

export function flagCounts(rows: Pick<FleetRow, "flags">[]): Record<Flag, number> {
  const c = Object.fromEntries(FLAGS.map((f) => [f, 0])) as Record<Flag, number>;
  for (const r of rows) for (const f of r.flags) if (isFlag(f)) c[f]++;
  return c;
}

export function fleetSummary(rows: FleetRow[]) {
  return {
    trucks: rows.length,
    allocated: rows.filter((r) => r.job_id).length,
    working: rows.filter((r) => r.trips > 0).length,
    trips: rows.reduce((s, r) => s + r.trips, 0),
    flagged: rows.filter((r) => r.flags.length).length,
  };
}

/** "Idle 3 days", "Never worked" */
export function idleText(r: Pick<FleetRow, "idle_days" | "last_active">): string {
  if (!r.last_active) return "No work on record";
  return `Idle ${r.idle_days} day${r.idle_days === 1 ? "" : "s"}`;
}

/** Trend ranges the dashboard offers, ending on the chosen day. */
export const RANGES = [7, 14, 30, 90] as const;
export type Range = (typeof RANGES)[number];
export const parseRange = (s: unknown): Range => {
  const n = Number(s);
  return (RANGES as readonly number[]).includes(n) ? (n as Range) : 14;
};
export const rangeStart = (to: string, days: Range) => addDays(to, -(days - 1));

/** A "nice" axis top and 3-4 gridlines for a bar chart. */
export function niceScale(max: number): { top: number; ticks: number[] } {
  if (max <= 0) return { top: 1, ticks: [0, 1] };
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw && Number.isInteger(s)) ?? Math.ceil(raw);
  const top = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let t = 0; t <= top; t += step) ticks.push(t);
  return { top, ticks };
}
