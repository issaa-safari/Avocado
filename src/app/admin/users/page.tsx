import type { Metadata } from "next";
import { AppHeader } from "@/components/app-header";
import { requirePerm } from "@/lib/auth";
import { accessSummary } from "@/lib/permissions";
import { formatPhone, isPhoneLoginEmail } from "@/lib/phone";
import { createClient } from "@/lib/supabase/server";
import { CreateUserForm, EditUserForm, type Base, type UserRow } from "./forms";

export const metadata: Metadata = { title: "Users" };

export default async function UsersPage() {
  const profile = await requirePerm("users");
  const supabase = await createClient();
  const [{ data: bases }, { data: users }] = await Promise.all([
    supabase.from("bases").select("id, name").order("sort_order"),
    supabase.from("profiles").select("id, full_name, phone, email, base_id, active, permissions, bases, all_bases").order("full_name"),
  ]);
  const baseName = new Map((bases ?? []).map((b) => [b.id, b.name]));
  const rows: UserRow[] = (users ?? []).map((u) => ({ ...u, email: isPhoneLoginEmail(u.email) ? null : u.email }));

  return (
    <>
      <AppHeader profile={profile} />
      <main className="mx-auto w-full max-w-3xl flex-1 space-y-6 px-4 py-6">
        <h1 className="text-xl font-bold">Users</h1>

        <section className="card">
          <h2 className="mb-3 font-semibold">Add a user</h2>
          <CreateUserForm bases={(bases ?? []) as Base[]} jobControl={profile.permissions.includes("job_control")} />
        </section>

        <section className="space-y-2">
          <h2 className="font-semibold">All users ({rows.length})</h2>
          {rows.map((u) => (
            <details key={u.id} className="card">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2">
                <span>
                  <span className={u.active ? "font-medium" : "font-medium text-slate-400 line-through"}>
                    {u.full_name}
                  </span>
                  <span className="block text-sm text-slate-500">
                    {accessSummary({ ...u, bases: (bases ?? []).filter((b) => u.bases.includes(b.id)).map((b) => b.id) }, (id) => baseName.get(id) ?? id)}
                    {u.phone ? ` · ${formatPhone(u.phone)}` : ""}
                    {u.email ? ` · ${u.email}` : ""}
                  </span>
                </span>
                <span className="text-sm text-brand-700">Edit</span>
              </summary>
              <div className="mt-4">
                <EditUserForm bases={(bases ?? []) as Base[]} user={u} jobControl={profile.permissions.includes("job_control")} />
              </div>
            </details>
          ))}
        </section>
      </main>
    </>
  );
}
