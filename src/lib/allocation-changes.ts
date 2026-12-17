// Changing a saved allocation: what changed, which changes need a reason, and
// the WhatsApp "update" message. The database (public.save_allocations) applies
// the same rules; this is for asking the dispatcher before saving.
import type { JobDraft, MasterData, Option } from "./allocation";

export const CHANGE_REASONS = [
  { id: "breakdown", label: "Breakdown" },
  { id: "driver_absent", label: "Driver absent" },
  { id: "client_changed", label: "Client changed plan" },
  { id: "moved", label: "Moved to another job" },
  { id: "wrong_entry", label: "Wrong entry (typing mistake)" },
  { id: "other", label: "Other (type it)" },
] as const;
export type ChangeReason = (typeof CHANGE_REASONS)[number]["id"];
export const reasonLabel = (id: string | null | undefined) => CHANGE_REASONS.find((r) => r.id === id)?.label.replace(/ \(.*\)$/, "") ?? "";

export const NIL_REASONS = [
  { id: "breakdown", label: "Breakdown" },
  { id: "no_cargo", label: "No cargo" },
  { id: "waiting", label: "Waiting at port" },
  { id: "driver_absent", label: "Driver absent" },
  { id: "loading", label: "Loading" },
  { id: "offloading", label: "Offloading" },
  { id: "waiting_fuel", label: "Waiting fuel" },
  { id: "other", label: "Other (type it in Remarks)" },
] as const;
export type NilReason = (typeof NIL_REASONS)[number]["id"];
export const nilReasonLabel = (id: string | null | undefined) => NIL_REASONS.find((r) => r.id === id)?.label.replace(/ \(.*\)$/, "") ?? "";

export type Reasons = Record<string, { reason: ChangeReason | ""; note: string }>;

/** One change to the saved allocation that needs a reason (key = allocation line id, or job:<id>). */
export type PendingChange = { key: string; text: string; suggested?: ChangeReason };

type Names = Pick<MasterData, "trucks" | "drivers" | "trailers" | "clients" | "jobTypes" | "statuses">;
const nameOf = (list: Option[], id: string | null | undefined) => (id ? (list.find((o) => o.id === id)?.label ?? "?") : "none");

/**
 * Changes between the saved allocation and the edited one that need a reason:
 * a truck taken off or replaced, a driver or trailer changed (not just filled
 * in), a job cancelled. Moving a truck between jobs on this list and adding
 * trucks or jobs need none.
 */
export function changesNeedingReason(saved: JobDraft[], edited: JobDraft[], m: Names, cancelledId: string | null): PendingChange[] {
  const out: PendingChange[] = [];
  const byId = new Map(edited.filter((j) => j.id).map((j) => [j.id!, j]));
  const onList = new Set(
    edited.filter((j) => !j.removed && j.status_id !== cancelledId).flatMap((j) => j.trucks.map((l) => l.truck_id).filter(Boolean)),
  );
  const title = (j: JobDraft) => (j.client_id ? nameOf(m.clients, j.client_id) : j.job_type_id ? nameOf(m.jobTypes, j.job_type_id) : "job");

  for (const s of saved) {
    if (!s.id) continue;
    const e = byId.get(s.id);
    if (!e || e.removed || (cancelledId && e.status_id === cancelledId && s.status_id !== cancelledId)) {
      out.push({ key: `job:${s.id}`, text: `Cancel the ${title(s)} job` });
      continue;
    }
    const lines = new Map(e.trucks.filter((l) => l.id).map((l) => [l.id!, l]));
    for (const sl of s.trucks) {
      if (!sl.id) continue;
      const plate = nameOf(m.trucks, sl.truck_id);
      const el = lines.get(sl.id);
      if (!el) {
        if (!onList.has(sl.truck_id)) out.push({ key: sl.id, text: `${plate} taken off the ${title(s)} job` });
        continue;
      }
      if (el.truck_id !== sl.truck_id) {
        out.push({ key: sl.id, text: `${plate} replaced by ${nameOf(m.trucks, el.truck_id)}`, suggested: "breakdown" });
        continue;
      }
      const parts: string[] = [];
      if (sl.driver_id && el.driver_id !== sl.driver_id)
        parts.push(`driver ${nameOf(m.drivers, sl.driver_id)} → ${nameOf(m.drivers, el.driver_id)}`);
      if (sl.trailer_id && el.trailer_id !== sl.trailer_id)
        parts.push(`trailer ${nameOf(m.trailers, sl.trailer_id)} → ${nameOf(m.trailers, el.trailer_id)}`);
      if (parts.length)
        out.push({ key: sl.id, text: `${plate}: ${parts.join(", ")}`, suggested: el.driver_id !== sl.driver_id ? "driver_absent" : undefined });
    }
  }
  return out;
}

/** Problems with the reasons typed: key -> message. */
export function reasonProblems(changes: PendingChange[], reasons: Reasons): Record<string, string> {
  const p: Record<string, string> = {};
  for (const c of changes) {
    const r = reasons[c.key];
    if (!r?.reason) p[c.key] = "Choose a reason.";
    else if (r.reason === "other" && !r.note.trim()) p[c.key] = "Type the reason.";
  }
  return p;
}

/** A logged change, as read from public.allocation_changes. */
export type LoggedChange = {
  id: string;
  job_id: string;
  kind: string;
  detail: string;
  reason: string | null;
  note: string | null;
  by_name: string | null;
  created_at: string;
};

/** "Breakdown – gearbox" */
export function reasonText(c: Pick<LoggedChange, "reason" | "note"> & { kind?: string }): string {
  // "KDX563S moved to another job" already says why
  const label = c.kind === "truck_moved" && c.reason === "moved" ? "" : reasonLabel(c.reason);
  return [label, c.note].filter(Boolean).join(" – ");
}

/**
 * WhatsApp message with only the changes made since the PDF was shared:
 *   *UPDATE – MOMBASA ALLOCATION*
 *   Sun 06/12/2026
 *   *1. APEX STEEL*
 *   • KDX566S replaced by KDX572R (Breakdown)
 */
export function updateText(opts: {
  base: string;
  dayLabel: string;
  jobs: { id: string; title: string }[];
  changes: LoggedChange[];
}): string {
  const lines = [`*UPDATE – ${opts.base.toUpperCase()} ALLOCATION*`, opts.dayLabel];
  opts.jobs.forEach((j, i) => {
    const cs = opts.changes.filter((c) => c.job_id === j.id);
    if (!cs.length) return;
    lines.push("", `*${i + 1}. ${j.title}*`);
    for (const c of cs) {
      const why = reasonText(c);
      lines.push(`• ${c.detail}${why ? ` (${why})` : ""}`);
    }
  });
  return lines.join("\n");
}

/** "1 job · 2 trucks" */
export const countText = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
