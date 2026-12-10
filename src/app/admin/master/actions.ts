"use server";
import { revalidatePath } from "next/cache";
import { requirePerm } from "@/lib/auth";
import { friendlyMasterError, listFor, parseMaster, type MasterKind } from "@/lib/master";
import { createClient } from "@/lib/supabase/server";

export type MasterState = { ok?: string; error?: string };

// Every change goes through the admin's own login, so RLS (admins only) and the audit log apply.

export async function saveMaster(_prev: MasterState, form: FormData): Promise<MasterState> {
  await requirePerm("master_data");
  const list = listFor(form.get("kind"));
  const id = typeof form.get("id") === "string" ? (form.get("id") as string) : "";
  const supabase = await createClient();
  const { data: bases } = await supabase.from("bases").select("id");
  const parsed = parseMaster(list.kind, form, (bases ?? []).map((b) => b.id as string));
  if (!parsed.ok) return { error: parsed.error };

  const name = parsed.values[list.nameCol];
  // an admin's edit counts as reviewed
  const { error } = id
    ? await supabase.from(list.table).update({ ...parsed.values, added_by_staff: false }).eq("id", id)
    : await supabase.from(list.table).insert(parsed.values);
  if (error) return { error: friendlyMasterError(error.message, list) };
  revalidatePath("/admin/master");
  revalidatePath("/");
  return { ok: id ? `${name} saved.` : `${name} added.` };
}

export async function setActive(kind: MasterKind, id: string, active: boolean): Promise<MasterState> {
  await requirePerm("master_data");
  const list = listFor(kind);
  const supabase = await createClient();
  const { error } = await supabase.from(list.table).update({ active }).eq("id", id).is("merged_into_id", null);
  if (error) return { error: friendlyMasterError(error.message, list) };
  revalidatePath("/admin/master");
  return { ok: active ? "Back on the lists." : "Hidden from the lists. History keeps it." };
}

export async function markReviewed(kind: MasterKind, ids: string[]): Promise<MasterState> {
  await requirePerm("master_data");
  const list = listFor(kind);
  if (!ids.length) return {};
  const supabase = await createClient();
  const { error } = await supabase.from(list.table).update({ added_by_staff: false }).in("id", ids.slice(0, 500));
  if (error) return { error: friendlyMasterError(error.message, list) };
  revalidatePath("/admin/master");
  revalidatePath("/");
  return { ok: ids.length === 1 ? "Marked as checked." : `${ids.length} marked as checked.` };
}

export async function mergeMaster(kind: MasterKind, from: string, into: string): Promise<MasterState> {
  await requirePerm("master_data");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("merge_master", { p_kind: kind, p_from: from, p_into: into });
  if (error) return { error: error.message };
  const r = data as { ok: boolean; error?: string; moved?: number };
  if (!r.ok) return { error: r.error ?? "Could not merge." };
  revalidatePath("/admin/master");
  revalidatePath("/");
  return { ok: `Merged. ${r.moved} record${r.moved === 1 ? "" : "s"} moved.` };
}
