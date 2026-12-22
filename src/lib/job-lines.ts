// Stage 4: one line per job. The totals come from one database function, so Home and Job control agree.
import { addDays, todayISO } from "@/lib/dates";
import type { createClient } from "@/lib/supabase/server";

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** Home and Job control both count the last 14 days (Nairobi). */
export const JOB_WINDOW_DAYS = 14;
export const MAX_JOB_DAYS = 62;

export type JobTotals = {
  from: string; to: string; jobs: number; to_match: number; ready: number; invoiced: number; open: number;
  notes_ready: number; notes_to_check: number; moved_no_note: number;
};

export function jobWindow(now = new Date()) {
  const to = todayISO(now);
  return { from: addDays(to, -(JOB_WINDOW_DAYS - 1)), to };
}

export async function jobTotals(supabase: Supabase, from?: string, to?: string): Promise<JobTotals | null> {
  const w = jobWindow();
  const { data, error } = await supabase.rpc("job_control_totals", { p_from: from ?? w.from, p_to: to ?? w.to });
  if (error || !data) return null;
  return data as JobTotals;
}
