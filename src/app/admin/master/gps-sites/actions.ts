"use server";
import { revalidatePath } from "next/cache";
import { requirePerm } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

export type LinkState = { ok?: string; error?: string };

/** Link a Wialon customer geofence to a client (empty client = unlink). Through the admin's login: RLS + audit apply. */
export async function linkSite(_prev: LinkState, form: FormData): Promise<LinkState> {
  await requirePerm("master_data");
  const geofence = Number(form.get("geofence"));
  const client = String(form.get("client") ?? "");
  if (!Number.isSafeInteger(geofence) || geofence <= 0) return { error: "Unknown site." };
  const supabase = await createClient();
  const { data: current } = await supabase.from("client_geofences").select("id, client_id").eq("wialon_geofence_id", geofence).maybeSingle();
  if ((current?.client_id ?? "") === client) return { ok: "No change." };
  if (current) {
    const { error } = await supabase.from("client_geofences").delete().eq("id", current.id);
    if (error) return { error: error.message };
  }
  if (client) {
    const { error } = await supabase.from("client_geofences").insert({ client_id: client, wialon_geofence_id: geofence });
    if (error) return { error: error.message };
  }
  revalidatePath("/admin/master/gps-sites");
  return { ok: client ? "Linked." : "Unlinked." };
}
