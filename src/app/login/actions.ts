"use server";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { normalizePhone, phoneLoginEmail } from "@/lib/phone";

export type LoginState = { error?: string; identifier?: string };

const WRONG = "Wrong phone number / email or password.";

/** Only allow redirects to paths on this site. */
function safeNext(next: FormDataEntryValue | null): string {
  const n = typeof next === "string" ? next : "";
  return n.startsWith("/") && !n.startsWith("//") && !n.startsWith("/\\") ? n : "/";
}

export async function login(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const identifier = String(formData.get("identifier") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  if (!identifier || !password) return { error: "Enter your phone number (or email) and password.", identifier };

  let email: string;
  if (identifier.includes("@")) {
    email = identifier.toLowerCase();
  } else {
    const phone = normalizePhone(identifier);
    if (!phone) return { error: "That phone number doesn't look right. Example: 0712 345 678", identifier };
    // A user may have a real email as their login; find it from the phone number.
    const { data } = await createAdminClient()
      .from("profiles")
      .select("email")
      .eq("phone", phone)
      .maybeSingle<{ email: string | null }>();
    email = data?.email ?? phoneLoginEmail(phone);
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error || !data.user) return { error: WRONG, identifier };

  const { data: profile } = await supabase
    .from("profiles")
    .select("active")
    .eq("id", data.user.id)
    .maybeSingle<{ active: boolean }>();
  if (!profile?.active) {
    await supabase.auth.signOut();
    return { error: "Your account is not active. Please ask the admin.", identifier };
  }

  redirect(safeNext(formData.get("next")));
}
