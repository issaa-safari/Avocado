// Stage 2B: truck progress steps (shared by the allocation screen, the shift report and the PDF).
import { formatDateTime } from "./dates";

export const STEPS = [
  { key: "allocated", label: "Allocated", short: "Alloc" },
  { key: "loading", label: "Loading", short: "Load" },
  { key: "on_way", label: "On Way", short: "Way" },
  { key: "arrived", label: "Arrived", short: "Arr" },
  { key: "offloaded", label: "Offloaded", short: "Off" },
  { key: "on_way_back", label: "On Way Back", short: "Back" },
  { key: "back_in_yard", label: "Back in Yard", short: "Yard" },
] as const;

export type StepKey = (typeof STEPS)[number]["key"];

export type StepRow = {
  kind: "step" | "problem" | "problem_cleared" | "moved" | "carried" | "finished";
  step: StepKey | null;
  at: string;
  source: "staff" | "gps";
  by: string | null;
  site: string | null;
  note: string | null;
  reason: string | null;
};

/** One truck line's progress, as truck_progress() returns it. */
export type TruckProgress = {
  line_id: string;
  truck_id: string;
  plate: string;
  line_date: string;
  slot: string;
  job_id: string;
  client: string | null;
  job_file: string | null;
  step: StepKey;
  step_at: string | null;
  problem: string | null;
  finished_at: string | null;
  finished_how: "yard" | "moved" | "job_completed" | null;
  moved_to: string | null;
  still_out: boolean;
  steps: StepRow[];
  hints: string[];
  queue_hours: number | null;
  inside_hours: number | null;
  site_time_source: "gps" | "staff" | null;
  site_name: string | null;
  can_move: boolean;
};

/** A truck the save found still out from an earlier day: the screen asks what happened. */
export type StillOutAsk = {
  line_id: string;
  truck_id: string;
  plate: string;
  date: string;
  step: StepKey;
  step_label: string;
  step_at: string | null;
  client: string | null;
  job_file: string | null;
};
export type StillOutAnswer = "yard" | "move";

export const stepIndex = (k: string | null | undefined) => STEPS.findIndex((s) => s.key === k);
export const stepLabel = (k: string | null | undefined) => STEPS.find((s) => s.key === k)?.label ?? "—";
export function nextStep(k: StepKey): (typeof STEPS)[number] | undefined {
  const i = stepIndex(k);
  return i >= 0 && i < STEPS.length - 1 ? STEPS[i + 1] : undefined;
}

/** Normalise rows from Supabase (numeric comes back as a string). */
export function toProgress(rows: Record<string, unknown>[] | null | undefined): TruckProgress[] {
  const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
  return (rows ?? []).map((r) => ({
    ...(r as unknown as TruckProgress),
    line_date: String(r.line_date).slice(0, 10),
    moved_to: r.moved_to ? String(r.moved_to).slice(0, 10) : null,
    queue_hours: num(r.queue_hours),
    inside_hours: num(r.inside_hours),
    hints: (r.hints as string[] | null) ?? [],
    steps: (r.steps as StepRow[] | null) ?? [],
  }));
}

/** 0.4 → "25 min", 2 → "2 h", 2.5 → "2.5 h". */
export function hoursText(h: number | null | undefined): string {
  if (h === null || h === undefined || Number.isNaN(h)) return "—";
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min`;
  return `${Number.isInteger(h) ? h : h.toFixed(1).replace(/\.0$/, "")} h`;
}

/** "Queue 2 h · Inside 5 h (GPS)" or "At the client 3 h (from staff)"; null when there is nothing to say. */
export function siteTimeText(p: Pick<TruckProgress, "queue_hours" | "inside_hours" | "site_time_source">): string | null {
  if (p.site_time_source === "gps") {
    const parts = [p.queue_hours ? `Queue ${hoursText(p.queue_hours)}` : null, `Inside ${hoursText(p.inside_hours)}`].filter(Boolean);
    return `${parts.join(" · ")} (GPS)`;
  }
  if (p.site_time_source === "staff") return `At the client ${hoursText(p.inside_hours)} (from staff)`;
  if (p.queue_hours) return `Queue ${hoursText(p.queue_hours)} (GPS)`;
  return null;
}

/** The latest time of each step that still counts (corrections are already left out by the database). */
export function stepTimes(rows: StepRow[]): Partial<Record<StepKey, StepRow>> {
  const out: Partial<Record<StepKey, StepRow>> = {};
  for (const r of rows) if ((r.kind === "step" || r.kind === "carried") && r.step) out[r.step] = r;
  return out;
}

/** Who set a step: "GPS · MAVUNO GATE" or "Caleb". */
export function sourceText(r: Pick<StepRow, "source" | "by" | "site" | "note" | "kind">): string {
  if (r.kind === "carried") return r.note ?? "Carried on";
  if (r.source === "gps") return r.note ?? (r.site ? `GPS · ${r.site}` : "GPS");
  return r.by ?? "Staff";
}

/** "14:05" on the given day, else "22/12 14:05" (Nairobi time). */
export function whenText(ts: string | null | undefined, day: string): string {
  if (!ts) return "";
  const f = formatDateTime(ts); // dd/mm/yyyy HH:mm
  const [d, m, y] = f.slice(0, 10).split("/");
  return `${y}-${m}-${d}` === day.slice(0, 10) ? f.slice(11) : `${d}/${m} ${f.slice(11)}`;
}

/** Nairobi "now" for a datetime-local input (yyyy-mm-ddThh:mm). Nairobi is UTC+3 all year. */
export function nairobiLocalNow(now = new Date()): string {
  return new Date(now.getTime() + 3 * 3600e3).toISOString().slice(0, 16);
}
/** datetime-local value (Nairobi) → ISO timestamp. */
export const fromNairobiLocal = (v: string) => new Date(`${v}:00+03:00`).toISOString();

/** How a finished line ended, for the screen. */
export function finishedText(p: Pick<TruckProgress, "finished_at" | "finished_how" | "moved_to" | "line_date">): string | null {
  if (!p.finished_at) return null;
  if (p.finished_how === "yard") return `Back in yard ${whenText(p.finished_at, p.line_date)}`;
  if (p.finished_how === "moved") return `Moved to the ${p.moved_to ? p.moved_to.slice(8, 10) + "/" + p.moved_to.slice(5, 7) : "next"} allocation`;
  return "Job completed";
}
