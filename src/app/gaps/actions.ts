"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requirePerm } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

const back = (form: FormData, extra: Record<string, string>) => {
  const q = new URLSearchParams();
  for (const k of ["days", "base"]) {
    const v = String(form.get(k) ?? "");
    if (v) q.set(k, v);
  }
  for (const [k, v] of Object.entries(extra)) q.set(k, v);
  return `/gaps?${q}`;
};

/** Mark a gap "ignore" (a driver's home, a fuel stop): it moves to the Ignored list. Through the user's login: RLS + audit apply. */
export async function ignoreGap(form: FormData) {
  await requirePerm("dashboard", "users");
  const lat = Number(form.get("lat"));
  const lon = Number(form.get("lon"));
  const radius = Math.round(Number(form.get("radius")));
  const reason = String(form.get("reason") ?? "").trim();
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) redirect(back(form, { error: "Unknown place." }));
  if (reason.length < 2 || reason.length > 200) redirect(back(form, { error: "Say why it can be ignored (2 to 200 characters)." }));
  const supabase = await createClient();
  const { error } = await supabase
    .from("gps_gap_ignores")
    .insert({ lat, lon, radius_m: Math.min(2000, Math.max(300, Number.isFinite(radius) ? radius : 300)), reason });
  if (error) redirect(back(form, { error: error.message }));
  revalidatePath("/gaps");
  redirect(back(form, { ok: "Ignored." }));
}

/** Bring an ignored gap back. */
export async function unignoreGap(form: FormData) {
  await requirePerm("dashboard", "users");
  const id = String(form.get("id") ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) redirect(back(form, { error: "Unknown place." }));
  const supabase = await createClient();
  const { error } = await supabase.from("gps_gap_ignores").delete().eq("id", id);
  if (error) redirect(back(form, { error: error.message }));
  revalidatePath("/gaps");
  redirect(back(form, { ok: "Back on the list." }));
}
