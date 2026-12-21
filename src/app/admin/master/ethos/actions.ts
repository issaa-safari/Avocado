"use server";
import { revalidatePath } from "next/cache";
import { requirePerm } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

export type MapState = { ok?: string; error?: string };

// Every decision goes through the person's own login: the database checks Master data, keeps who
// and when, and writes the audit log.
async function rpc(fn: string, args: Record<string, unknown>, done: string): Promise<MapState> {
  await requirePerm("master_data");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc(fn, args);
  if (error) return { error: error.message };
  const r = data as { ok: boolean; error?: string };
  if (!r.ok) return { error: r.error ?? "Could not save." };
  revalidatePath("/admin/master/ethos");
  return { ok: done };
}

export async function mapName(id: string, kind: "owner" | "not_owner" | "pending", client: string | null, label: string) {
  const done = kind === "owner" ? `${label}: saved.` : kind === "not_owner" ? `${label}: not a cargo owner.` : `${label}: back on the waiting list.`;
  return rpc("map_ethos_name", { p_id: id, p_kind: kind, p_client: client }, done);
}

/** Add the Ethos company as a new client (or use the client with that name) and link the spelling. */
export async function mapNewClient(id: string, name: string, label: string) {
  return rpc("map_ethos_name_new_client", { p_id: id, p_name: name }, `${label}: linked to the client ${name.trim()}.`);
}

export async function linkDriver(ethosId: string, driver: string | null, ethosName: string | null) {
  return rpc("link_ethos_driver", { p_ethos_id: ethosId, p_driver: driver, p_ethos_name: ethosName }, driver ? `${ethosId} linked.` : `${ethosId} unlinked.`);
}

export async function importDriver(ethosId: string, name: string, phone: string | null, base: string | null) {
  return rpc("import_ethos_driver", { p_ethos_id: ethosId, p_name: name, p_phone: phone, p_base: base }, `${name} added to Ops and linked.`);
}

export async function linkTrailer(ethosId: string, trailer: string | null) {
  return rpc("link_ethos_trailer", { p_ethos_id: ethosId, p_trailer: trailer }, trailer ? `${ethosId} linked.` : `${ethosId} unlinked.`);
}

export async function importTrailer(ethosId: string) {
  return rpc("import_ethos_trailer", { p_ethos_id: ethosId }, `${ethosId} added to Ops and linked.`);
}
