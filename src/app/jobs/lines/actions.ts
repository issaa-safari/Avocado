"use server";
import { requirePerm } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

export type JobItem = {
  kind: "unit" | "note" | "trip" | "invoice"; d: string | null; plate: string | null; name: string; level: string | null;
  why: string | null; status: string | null; trips: number | null; cancelled: boolean; billed: boolean; ready: boolean;
  to_check: boolean; no_line: boolean; info: string | null;
};

/** The items of one job (opened on the screen). The database checks job control. */
export async function jobDetail(key: string, from: string, to: string): Promise<{ rows?: JobItem[]; error?: string }> {
  await requirePerm("job_control");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("job_line_detail", { p_key: key, p_from: from, p_to: to });
  if (error) return { error: error.message };
  return { rows: (data ?? []) as JobItem[] };
}
