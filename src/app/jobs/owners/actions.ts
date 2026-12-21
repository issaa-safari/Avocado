"use server";
import { revalidatePath } from "next/cache";
import { requirePerm } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

export type OwnerState = { ok?: string; error?: string };

/** Job control sets (or clears, client null) the cargo owner of one Job File. The database checks the permission. */
export async function setFileOwner(file: string, client: string | null, reason: string): Promise<OwnerState> {
  await requirePerm("job_control");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("set_job_file_owner", { p_file: file, p_client: client, p_reason: reason || null });
  if (error) return { error: error.message };
  const r = data as { ok: boolean; error?: string };
  if (!r.ok) return { error: r.error ?? "Could not save." };
  revalidatePath("/jobs/owners");
  return { ok: client ? `${file}: owner saved.` : `${file}: back to the rule.` };
}
