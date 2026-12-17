import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { PRESETS, can, matchingPreset, type Permission } from "@/lib/permissions";

/** The preset a user was set up from (null = custom). Permissions decide what they may do. */
export type Role = "admin" | "manager" | "dispatcher" | "clerk";

export type Profile = {
  id: string;
  full_name: string;
  phone: string | null;
  email: string | null;
  role: Role | null;
  /** home base (the first of their bases) */
  base_id: string | null;
  active: boolean;
  permissions: Permission[];
  bases: string[];
  all_bases: boolean;
};

/** "Dispatcher" when the permissions match a preset, else "Custom access". */
export function accessLabel(p: Pick<Profile, "permissions" | "all_bases">): string {
  const preset = matchingPreset(p.permissions, p.all_bases);
  return preset ? PRESETS[preset].label : "Custom access";
}

/** The logged-in user's profile, or null. Verified server-side (JWT signature via getClaims). Cached per request. */
export const getProfile = cache(async (): Promise<Profile | null> => {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const userId = data?.claims?.sub;
  if (!userId) return null;
  const { data: profile } = await supabase
    .from("profiles")
    .select("id, full_name, phone, email, role, base_id, active, permissions, bases, all_bases")
    .eq("id", userId)
    .maybeSingle<Profile>();
  return profile && profile.active ? profile : null;
});

/** Use at the top of every protected page / action. */
export async function requireProfile(): Promise<Profile> {
  const profile = await getProfile();
  if (!profile) redirect("/login");
  return profile;
}

/** Needs at least one of these permissions. */
export async function requirePerm(...perms: Permission[]): Promise<Profile> {
  const profile = await requireProfile();
  if (!can(profile, ...perms)) redirect("/?denied=1");
  return profile;
}
