"use server";
import { revalidatePath } from "next/cache";
import { requirePerm } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

export type SiteState = { ok?: string; error?: string };

// Every change goes through the person's own login: the database checks Master data (RLS) and writes
// the audit log with who and when.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const uuid = (f: FormData, k: string) => {
  const v = String(f.get(k) ?? "");
  return UUID.test(v) ? v : null;
};
const geofence = (f: FormData, k = "geofence") => {
  const v = Number(f.get(k));
  return Number.isSafeInteger(v) && v > 0 ? v : null;
};
/** Empty = null; otherwise hours between 0 and 240. */
function hours(f: FormData, k: string): number | null | "bad" {
  const raw = String(f.get(k) ?? "").trim().replace(",", ".");
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 && n <= 240 ? Math.round(n * 100) / 100 : "bad";
}

async function done(error: { message: string } | null, ok: string): Promise<SiteState> {
  if (error) return { error: error.message.includes("client_geofences_client_site_key") ? "Already linked." : error.message };
  revalidatePath("/admin/master/sites");
  return { ok };
}

export async function addClientSite(_p: SiteState, f: FormData): Promise<SiteState> {
  await requirePerm("master_data");
  const client = uuid(f, "client"), g = geofence(f), free = hours(f, "free_hours");
  const role = f.get("role") === "queue" ? "queue" : "site";
  if (!client || !g) return { error: "Choose a site." };
  if (free === "bad") return { error: "Free hours: a number from 0 to 240, or empty." };
  const supabase = await createClient();
  const { error } = await supabase.from("client_geofences").insert({ client_id: client, wialon_geofence_id: g, role, free_hours: free });
  return done(error, "Site added.");
}

export async function updateClientSite(_p: SiteState, f: FormData): Promise<SiteState> {
  await requirePerm("master_data");
  const id = uuid(f, "id"), free = hours(f, "free_hours");
  const role = f.get("role") === "queue" ? "queue" : "site";
  if (!id) return { error: "Unknown link." };
  if (free === "bad") return { error: "Free hours: a number from 0 to 240, or empty." };
  const supabase = await createClient();
  const { error } = await supabase.from("client_geofences").update({ role, free_hours: free }).eq("id", id);
  return done(error, "Saved.");
}

export async function removeClientSite(_p: SiteState, f: FormData): Promise<SiteState> {
  await requirePerm("master_data");
  const id = uuid(f, "id");
  if (!id) return { error: "Unknown link." };
  const supabase = await createClient();
  const { error } = await supabase.from("client_geofences").delete().eq("id", id);
  return done(error, "Removed from this client.");
}

export async function setClientFreeHours(_p: SiteState, f: FormData): Promise<SiteState> {
  await requirePerm("master_data");
  const client = uuid(f, "client"), free = hours(f, "free_hours");
  if (!client) return { error: "Unknown client." };
  if (free === null || free === "bad") return { error: "Free hours: a number from 0 to 240." };
  const supabase = await createClient();
  const { error } = await supabase.from("clients").update({ free_hours: free }).eq("id", client);
  return done(error, "Free hours saved.");
}

export async function linkPlace(_p: SiteState, f: FormData): Promise<SiteState> {
  await requirePerm("master_data");
  const place = uuid(f, "place"), g = geofence(f);
  if (!place || !g) return { error: "Choose a place and a site." };
  const supabase = await createClient();
  const { error } = await supabase.from("place_geofences").insert({ place_id: place, wialon_geofence_id: g });
  return done(error?.message.includes("place_geofences_place_id") ? { message: "Already linked." } : error, "Place linked.");
}

export async function unlinkPlace(_p: SiteState, f: FormData): Promise<SiteState> {
  await requirePerm("master_data");
  const id = uuid(f, "id");
  if (!id) return { error: "Unknown link." };
  const supabase = await createClient();
  const { error } = await supabase.from("place_geofences").delete().eq("id", id);
  return done(error, "Place unlinked.");
}

export async function setArea(_p: SiteState, f: FormData): Promise<SiteState> {
  await requirePerm("master_data");
  const g = geofence(f);
  const area = String(f.get("area") ?? "").trim().replace(/\s+/g, " ");
  if (!g) return { error: "Unknown site." };
  if (area && (area.length < 2 || area.length > 60)) return { error: "Area: 2 to 60 letters, or empty." };
  const supabase = await createClient();
  const { error } = area
    ? await supabase.from("site_settings").upsert({ wialon_geofence_id: g, area, updated_at: new Date().toISOString() })
    : await supabase.from("site_settings").delete().eq("wialon_geofence_id", g);
  return done(error, area ? "Area saved." : "Area removed.");
}

/** A truck's visits to a site on a day: the client ("client") or "wrong"; "clear" removes the decision. */
export async function decideVisit(_p: SiteState, f: FormData): Promise<SiteState> {
  await requirePerm("master_data");
  const truck = uuid(f, "truck"), g = geofence(f), day = String(f.get("date") ?? "");
  const decision = String(f.get("decision") ?? "");
  if (!truck || !g || !DATE.test(day)) return { error: "Unknown visit." };
  const supabase = await createClient();
  const key = { truck_id: truck, geofence_id: g, arrived_date: day };
  if (decision === "clear") {
    const { error } = await supabase.from("visit_decisions").delete().match(key);
    return done(error, "Decision removed.");
  }
  const client = decision === "client" ? uuid(f, "client") : null;
  if (decision === "client" && !client) return { error: "Choose the client." };
  if (decision !== "client" && decision !== "wrong") return { error: "Choose what to do." };
  const note = String(f.get("note") ?? "").trim().slice(0, 300) || null;
  const { error } = await supabase
    .from("visit_decisions")
    .upsert({ ...key, decision, client_id: client, note, decided_at: new Date().toISOString() }, { onConflict: "truck_id,geofence_id,arrived_date" });
  return done(error, decision === "wrong" ? "Marked wrong." : "Client saved.");
}
