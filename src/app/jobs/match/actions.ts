"use server";
import { revalidatePath } from "next/cache";
import { requirePerm } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

export type MatchState = { ok?: string; error?: string };
export type LineOption = { line_id: string; date: string; client: string | null; route: string; job_files: string | null; job_type: string | null };

type R = { ok: boolean; error?: string; job_file_written?: boolean; job_file_kept?: string | null };

async function call(fn: string, args: Record<string, unknown>): Promise<R | { ok: false; error: string }> {
  await requirePerm("job_control");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc(fn, args);
  if (error) return { ok: false, error: error.message };
  return data as R;
}

/** Confirm a delivery note's truck-day (optionally another line). The database writes the Job File only where the line has none. */
export async function confirmLink(link: string, line: string | null, note: string): Promise<MatchState> {
  const r = await call("ethos_link_confirm", { p_link: link, p_line: line, p_note: note || null });
  if (!r.ok) return { error: r.error ?? "Could not confirm." };
  revalidatePath("/jobs/match");
  const x = r as R;
  return {
    ok: x.job_file_written
      ? "Confirmed. The Job File was added to the allocation."
      : x.job_file_kept
        ? `Confirmed. The allocation keeps its Job File (${x.job_file_kept}).`
        : "Confirmed.",
  };
}

export async function rejectLink(link: string, note: string): Promise<MatchState> {
  const r = await call("ethos_link_reject", { p_link: link, p_note: note || null });
  if (!r.ok) return { error: r.error ?? "Could not save." };
  revalidatePath("/jobs/match");
  return { ok: "Marked: not this truck's job." };
}

export async function resetLink(link: string): Promise<MatchState> {
  const r = await call("ethos_link_reset", { p_link: link });
  if (!r.ok) return { error: r.error ?? "Could not save." };
  revalidatePath("/jobs/match");
  return { ok: "Back to automatic." };
}

export async function lineOptions(link: string): Promise<{ rows?: LineOption[]; error?: string }> {
  await requirePerm("job_control");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("ethos_link_line_options", { p_link: link });
  if (error) return { error: error.message };
  return { rows: (data ?? []) as LineOption[] };
}

export async function runNow(from: string, to: string): Promise<MatchState> {
  const r = (await call("ethos_match_now", { p_from: from, p_to: to })) as R & { records?: number; changed?: number };
  if (!r.ok) return { error: r.error ?? "Could not run." };
  revalidatePath("/jobs/match");
  return { ok: `Checked ${r.records ?? 0} records, ${r.changed ?? 0} changed.` };
}
