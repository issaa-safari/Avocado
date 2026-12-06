import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export type Role = "admin" | "manager" | "dispatcher" | "clerk";

export type Profile = {
  id: string;
  full_name: string;
  phone: string | null;
  email: string | null;
  role: Role;
  base_id: string | null;
  active: boolean;
};

export const ROLE_LABELS: Record<Role, string> = {
  admin: "Admin",
  manager: "Manager",
  dispatcher: "Dispatcher",
  clerk: "Shift clerk",
};

/** The logged-in user's profile, or null. Verified server-side (JWT signature via getClaims). Cached per request. */
export const getProfile = cache(async (): Promise<Profile | null> => {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const userId = data?.claims?.sub;
  if (!userId) return null;
  const { data: profile } = await supabase
    .from("profiles")
    .select("id, full_name, phone, email, role, base_id, active")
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

export async function requireRole(...roles: Role[]): Promise<Profile> {
  const profile = await requireProfile();
  if (!roles.includes(profile.role)) redirect("/?denied=1");
  return profile;
}
