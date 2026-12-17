"use server";
import { revalidatePath } from "next/cache";
import { requirePerm } from "@/lib/auth";
import { keepJobControl } from "@/lib/permissions";
import { isPhoneLoginEmail } from "@/lib/phone";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { loginEmailFor, parsePassword, parseUserInput } from "@/lib/users";

export type FormState = { ok?: string; error?: string };

async function baseIds(): Promise<string[]> {
  const supabase = await createClient();
  const { data } = await supabase.from("bases").select("id");
  return (data ?? []).map((b) => b.id as string);
}

function friendly(msg: string): string {
  if (/already (been )?registered|already exists|duplicate key.*email/i.test(msg)) return "Someone already uses that email.";
  if (/profiles_phone_key|duplicate key.*phone/i.test(msg)) return "Someone already uses that phone number.";
  return msg;
}

export async function createUser(_prev: FormState, form: FormData): Promise<FormState> {
  const me = await requirePerm("users");
  const input = parseUserInput(form, await baseIds());
  if (!input.ok) return { error: input.error };
  input.value.permissions = keepJobControl(input.value.permissions, [], me.permissions.includes("job_control"));
  const pw = parsePassword(form);
  if (!pw.ok) return { error: pw.error };

  const u = input.value;
  const admin = createAdminClient();
  const loginEmail = loginEmailFor(u);
  const { data, error } = await admin.auth.admin.createUser({
    email: loginEmail,
    password: pw.value,
    email_confirm: true,
    user_metadata: { full_name: u.full_name },
  });
  if (error || !data.user) return { error: friendly(error?.message ?? "Could not create the login.") };

  // Insert the profile as the admin (not the service role) so the audit log records who did it.
  const supabase = await createClient();
  const { error: pErr } = await supabase.from("profiles").insert({
    id: data.user.id,
    full_name: u.full_name,
    phone: u.phone,
    email: loginEmail,
    role: u.role,
    base_id: u.base_id,
    permissions: u.permissions,
    bases: u.bases,
    all_bases: u.all_bases,
  });
  if (pErr) {
    await admin.auth.admin.deleteUser(data.user.id); // don't leave a login without a profile
    return { error: friendly(pErr.message) };
  }
  revalidatePath("/admin/users");
  return { ok: `${u.full_name} added. They log in with ${u.phone ? "their phone number" : u.email}.` };
}

export async function updateUser(_prev: FormState, form: FormData): Promise<FormState> {
  const me = await requirePerm("users");
  const id = String(form.get("id") ?? "");
  const input = parseUserInput(form, await baseIds());
  if (!input.ok) return { error: input.error };
  const u = input.value;
  const active = form.get("active") === "on";
  if (id === me.id && (!u.permissions.includes("users") || !active))
    return { error: "You can't take away your own Users permission or block yourself. Ask another admin." };

  const supabase = await createClient();
  const { data: current } = await supabase.from("profiles").select("email, permissions").eq("id", id).maybeSingle();
  if (!current) return { error: "User not found." };
  u.permissions = keepJobControl(u.permissions, current.permissions ?? [], me.permissions.includes("job_control"));

  // Keep the login address in step with the phone / email the admin typed.
  const admin = createAdminClient();
  const newLogin = loginEmailFor(u);
  const authUpdate: { email?: string; email_confirm?: boolean; ban_duration: string } = {
    ban_duration: active ? "none" : "876000h", // deactivated users can't log in at all
  };
  if (newLogin !== current.email && (u.email || isPhoneLoginEmail(current.email))) {
    authUpdate.email = newLogin;
    authUpdate.email_confirm = true;
  }
  const { error: aErr } = await admin.auth.admin.updateUserById(id, authUpdate);
  if (aErr) return { error: friendly(aErr.message) };

  const { error } = await supabase
    .from("profiles")
    .update({
      full_name: u.full_name,
      phone: u.phone,
      email: authUpdate.email ?? current.email,
      role: u.role,
      base_id: u.base_id,
      permissions: u.permissions,
      bases: u.bases,
      all_bases: u.all_bases,
      active,
    })
    .eq("id", id);
  if (error) return { error: friendly(error.message) };
  revalidatePath("/admin/users");
  return { ok: "Saved." };
}

export async function resetPassword(_prev: FormState, form: FormData): Promise<FormState> {
  await requirePerm("users");
  const id = String(form.get("id") ?? "");
  const pw = parsePassword(form);
  if (!pw.ok) return { error: pw.error };
  const { error } = await createAdminClient().auth.admin.updateUserById(id, { password: pw.value });
  if (error) return { error: error.message };
  return { ok: "Password changed. Tell the user their new password." };
}
