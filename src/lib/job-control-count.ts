// The Home "to check" badge: a saved count, so Home does not work out all of Job control on every visit.
// The count is the Job control page's own number (same function); see migration 20261229000100.
import { jobControlData, type JobControlData } from "@/lib/job-control-data";
import { COUNTED_SECTIONS } from "@/lib/job-control";
import type { createClient } from "@/lib/supabase/server";

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** Older than this, Home refreshes the count after the page has been sent. */
export const COUNT_FRESH_MS = 15 * 60_000;

export type SavedCount = { toCheck: number; at: string };

export async function readSavedCount(supabase: Supabase): Promise<SavedCount | null> {
  const { data } = await supabase.from("job_control_snapshot").select("to_check, computed_at").eq("id", 1).maybeSingle();
  return data ? { toCheck: data.to_check as number, at: data.computed_at as string } : null;
}

export function isFresh(saved: SavedCount | null, now = Date.now()) {
  return !!saved && now - new Date(saved.at).getTime() < COUNT_FRESH_MS;
}

/** Save the count of an already worked-out Job control result (the /jobs page). Errors are ignored. */
export async function saveCount(supabase: Supabase, d: JobControlData) {
  const sections = Object.fromEntries(COUNTED_SECTIONS.map((s) => [s.key, d[s.key].length]));
  await supabase.rpc("job_control_snapshot_save", { p_to_check: d.count, p_sections: sections, p_computed_at: d.now }).then(
    () => undefined,
    () => undefined,
  );
}

/** Work out Job control and save the count (Home, after the page is sent, when the saved count is old). */
export async function refreshCount(supabase: Supabase) {
  try {
    await saveCount(supabase, await jobControlData(supabase));
  } catch {
    // best effort: the badge keeps the last saved count
  }
}
