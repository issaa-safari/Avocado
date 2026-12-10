import type { Metadata } from "next";
import { AppHeader } from "@/components/app-header";
import { requirePerm } from "@/lib/auth";
import { can, myBases } from "@/lib/permissions";
import { addDays, formatDate, formatDateTime, todayISO } from "@/lib/dates";
import { shiftName } from "@/lib/shift";
import { createClient } from "@/lib/supabase/server";
import { ReportChooser } from "./report-chooser";

export const metadata: Metadata = { title: "Reports" };

/** Shared links work for 7 days. */
function linksValidSince(): string {
  return new Date(Date.now() - 7 * 86400_000).toISOString();
}

export default async function ReportsPage() {
  const profile = await requirePerm("reports");
  const supabase = await createClient();
  const today = todayISO();
  // same as the database (app.can_read_date): any date with "Any date", Dashboard, History or Users
  const anyDate = can(profile, "any_date", "dashboard", "history", "users");

  const [{ data: allBases }, { data: recent }] = await Promise.all([
    supabase.from("bases").select("id, name, has_shifts").eq("active", true).order("sort_order"),
    // links work for 7 days; RLS limits staff to today and yesterday
    supabase
      .from("reports")
      .select("id, kind, date, shift, base_id, created_at")
      .gte("created_at", linksValidSince())
      .order("created_at", { ascending: false })
      .limit(30),
  ]);
  const baseName = (id: string | null) => (allBases ?? []).find((b) => b.id === id)?.name ?? id ?? "";
  const bases = myBases(profile, allBases ?? []);
  const canPickBase = bases.length > 1;

  return (
    <>
      <AppHeader profile={profile} baseName={canPickBase ? undefined : bases[0]?.name} />
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-6">
        <h1 className="text-xl font-bold">Reports</h1>
        <p className="text-sm text-slate-600">Make a PDF of an allocation or a shift report and share it on WhatsApp.</p>

        <ReportChooser
          today={today}
          minDate={anyDate ? undefined : addDays(today, -1)}
          bases={bases.map((b) => ({ id: b.id, label: b.name }))}
          canPickBase={canPickBase}
          defaultBase={bases.find((b) => b.id === profile.base_id)?.id ?? bases[0]?.id ?? "mombasa"}
          canAllocation={can(profile, "allocation.view", "allocation.edit")}
          shiftBases={bases.filter((b) => b.has_shifts).map((b) => b.id)}
        />

        <section className="mt-8">
          <h2 className="font-semibold">Recent reports</h2>
          {!recent?.length ? (
            <p className="mt-2 text-sm text-slate-500">No reports in the last 7 days.</p>
          ) : (
            <ul className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
              {recent.map((r) => (
                <li key={r.id}>
                  <a href={`/r/${r.id}`} target="_blank" rel="noopener noreferrer" className="flex items-center justify-between gap-3 px-4 py-3">
                    <span>
                      <span className="font-medium">
                        {baseName(r.base_id)} {r.kind === "allocation" ? "allocation" : shiftName(r.shift).toLowerCase()} {formatDate(r.date)}
                      </span>
                      <span className="block text-xs text-slate-500">Made {formatDateTime(r.created_at)}</span>
                    </span>
                    <span className="text-sm font-medium text-brand-700">PDF →</span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </>
  );
}
