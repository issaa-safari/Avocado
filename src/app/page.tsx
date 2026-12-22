import Link from "next/link";
import { after } from "next/server";
import { AppHeader } from "@/components/app-header";
import { accessLabel, requireProfile } from "@/lib/auth";
import { formatDate, todayISO } from "@/lib/dates";
import { isFresh, readSavedCount, refreshCount } from "@/lib/job-control-count";
import { jobTotals } from "@/lib/job-lines";
import { JobTotalsCard } from "@/components/job-totals-card";
import { LISTS } from "@/lib/master";
import { can, myBases, type Permission } from "@/lib/permissions";
import { createClient } from "@/lib/supabase/server";

/** A tile shows when the person has any one of its permissions. */
type Tile = { title: string; text: string; href?: string; perms: Permission[]; phase?: number };

const TILES: Tile[] = [
  { title: "Allocation", text: "Today's trucks, jobs and drivers", href: "/allocation", perms: ["allocation.view", "allocation.edit"] },
  { title: "Shift report", text: "Trips per truck: per shift at Mombasa, whole day elsewhere", href: "/shift", perms: ["shift.enter", "shift.close", "shift.reopen"] },
  { title: "Reports", text: "PDF and WhatsApp share", href: "/reports", perms: ["reports"] },
  { title: "Dashboard", text: "Fleet status, flags and trends", href: "/dashboard", perms: ["dashboard"] },
  { title: "Control", text: "GPS checks: moving without allocation, speeding, long stops, waiting time", href: "/control", perms: ["dashboard", "users"] },
  { title: "Geofence gaps", text: "Where trucks stop outside known sites: geofences to add or make bigger", href: "/gaps", perms: ["dashboard", "users"] },
  { title: "History", text: "Search past trips and allocations, download Excel / CSV", href: "/history", perms: ["history"] },
];

/** Values staff added that an admin hasn't checked yet, across all lists. */
async function reviewCount(supabase: Awaited<ReturnType<typeof createClient>>): Promise<number> {
  const counts = await Promise.all(
    LISTS.map((l) =>
      supabase.from(l.table).select("id", { count: "exact", head: true }).eq("added_by_staff", true).is("merged_into_id", null),
    ),
  );
  return counts.reduce((s, c) => s + (c.count ?? 0), 0);
}

export default async function Home({ searchParams }: PageProps<"/">) {
  const profile = await requireProfile();
  const { denied } = await searchParams;
  const supabase = await createClient();
  const { data: allBases } = await supabase.from("bases").select("id, name, has_shifts").eq("active", true).order("sort_order");
  const bases = myBases(profile, allBases ?? []);
  const where = profile.all_bases ? "All bases" : bases.map((b) => b.name).join(", ");

  const tiles = TILES.filter((t) => can(profile, ...t.perms));
  const isAdmin = can(profile, "users", "master_data");
  const toCheck = can(profile, "master_data") ? await reviewCount(supabase) : 0;
  // Job control alerts are in the app only, for people with job_control. The badge reads the saved count (fast); when it
  // is older than 15 minutes it is worked out again after this page has been sent.
  const [saved, totals] = can(profile, "job_control") ? await Promise.all([readSavedCount(supabase), jobTotals(supabase)]) : [null, null];
  if (can(profile, "job_control") && !isFresh(saved)) after(() => refreshCount(supabase));
  const jobAlerts = saved?.toCheck ?? null;

  return (
    <>
      <AppHeader profile={profile} baseName={bases.length === 1 ? bases[0].name : undefined} />
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-6">
        <h1 className="text-xl font-bold">Hello, {profile.full_name.split(" ")[0]} 👋</h1>
        <p className="text-slate-600">
          {formatDate(todayISO())} · {accessLabel(profile)}
          {where ? ` · ${where}` : ""}
        </p>

        {denied && (
          <p role="alert" className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
            You don&apos;t have access to that page.
          </p>
        )}

        {isAdmin && (
          <section className="mt-6 rounded-xl border-2 border-accent-500 bg-amber-50 p-4">
            <h2 className="text-sm font-bold uppercase tracking-wide text-amber-800">Admin</h2>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {can(profile, "users") && (
              <Link href="/admin/users" className="card block hover:border-brand-600">
                <h3 className="font-semibold text-brand-700">Users →</h3>
                <p className="text-sm text-slate-600">Add staff, set their permissions and bases, reset passwords</p>
              </Link>
              )}
              {can(profile, "master_data") && (
              <Link href="/admin/master" className="card block hover:border-brand-600">
                <h3 className="font-semibold text-brand-700">
                  Master data →
                  {toCheck > 0 && (
                    <span className="ml-2 rounded-full bg-accent-500 px-2 py-0.5 text-xs text-brand-900">{toCheck} to check</span>
                  )}
                </h3>
                <p className="text-sm text-slate-600">Trucks, drivers, clients, places: check new values and merge duplicates</p>
              </Link>
              )}
            </div>
          </section>
        )}

        {can(profile, "job_control") && (
          <Link href="/jobs" className="card mt-6 block border-2 hover:border-brand-600" data-testid="job-control-tile">
            <h2 className="font-semibold text-brand-700">
              Job control →
              {jobAlerts != null && (
                <span className={`ml-2 rounded-full px-2 py-0.5 text-xs ${jobAlerts ? "bg-red-600 text-white" : "bg-green-100 text-green-800"}`}>
                  {jobAlerts ? `${jobAlerts} to check` : "all clear"}
                </span>
              )}
            </h2>
            <p className="text-sm text-slate-600">Job Files, unauthorised jobs, delivery notes and invoicing from Ethos</p>
          </Link>
        )}
        {can(profile, "job_control") && <JobTotalsCard totals={totals} compact />}

        <div className="mt-6 grid gap-3 sm:grid-cols-2">
          {tiles.map((t) =>
            t.href ? (
              <Link key={t.title} href={t.href} className="card block hover:border-brand-600">
                <h2 className="font-semibold text-brand-700">{t.title} →</h2>
                <p className="text-sm text-slate-600">{t.text}</p>
              </Link>
            ) : (
              <div key={t.title} className="card opacity-70">
                <h2 className="font-semibold">{t.title}</h2>
                <p className="text-sm text-slate-600">{t.text}</p>
                <p className="mt-2 text-xs font-medium text-slate-400">Coming in phase {t.phase}</p>
              </div>
            ),
          )}
        </div>
      </main>
    </>
  );
}
