import Link from "next/link";
import { AppHeader } from "@/components/app-header";
import { requireProfile, ROLE_LABELS, type Role } from "@/lib/auth";
import { formatDate, todayISO } from "@/lib/dates";
import { LISTS } from "@/lib/master";
import { createClient } from "@/lib/supabase/server";

type Tile = { title: string; text: string; href?: string; roles: Role[]; phase?: number };

const TILES: Tile[] = [
  { title: "Allocation", text: "Today's trucks, jobs and drivers", href: "/allocation", roles: ["admin", "dispatcher"] },
  { title: "Shift report", text: "Trips per truck for a shift", href: "/shift", roles: ["admin", "dispatcher", "clerk"] },
  { title: "Reports", text: "PDF and WhatsApp share", href: "/reports", roles: ["admin", "manager", "dispatcher", "clerk"] },
  { title: "Dashboard", text: "Fleet status, flags and trends", href: "/dashboard", roles: ["admin", "manager"] },
  { title: "History", text: "Search past trips and allocations, download Excel / CSV", href: "/history", roles: ["admin", "manager"] },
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
  const { data: base } = profile.base_id
    ? await supabase.from("bases").select("name, has_shifts").eq("id", profile.base_id).maybeSingle<{ name: string; has_shifts: boolean }>()
    : { data: null };

  // Shift reports are only for Mombasa shunting: staff at other bases don't see the tile.
  const noShifts = profile.role !== "admin" && !base?.has_shifts;
  const tiles = TILES.filter((t) => t.roles.includes(profile.role) && !(noShifts && t.href === "/shift"));
  const toCheck = profile.role === "admin" ? await reviewCount(supabase) : 0;

  return (
    <>
      <AppHeader profile={profile} baseName={base?.name} />
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-6">
        <h1 className="text-xl font-bold">Hello, {profile.full_name.split(" ")[0]} 👋</h1>
        <p className="text-slate-600">
          {formatDate(todayISO())} · {ROLE_LABELS[profile.role]}
          {base?.name ? ` · ${base.name}` : ""}
        </p>

        {denied && (
          <p role="alert" className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
            You don&apos;t have access to that page.
          </p>
        )}

        {profile.role === "admin" && (
          <section className="mt-6 rounded-xl border-2 border-accent-500 bg-amber-50 p-4">
            <h2 className="text-sm font-bold uppercase tracking-wide text-amber-800">Admin</h2>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Link href="/admin/users" className="card block hover:border-brand-600">
                <h3 className="font-semibold text-brand-700">Users →</h3>
                <p className="text-sm text-slate-600">Add staff, change roles, reset passwords</p>
              </Link>
              <Link href="/admin/master" className="card block hover:border-brand-600">
                <h3 className="font-semibold text-brand-700">
                  Master data →
                  {toCheck > 0 && (
                    <span className="ml-2 rounded-full bg-accent-500 px-2 py-0.5 text-xs text-brand-900">{toCheck} to check</span>
                  )}
                </h3>
                <p className="text-sm text-slate-600">Trucks, drivers, clients, places: check new values and merge duplicates</p>
              </Link>
              <Link href="/allocation" className="card block hover:border-brand-600">
                <h3 className="font-semibold text-brand-700">Allocations, all bases →</h3>
                <p className="text-sm text-slate-600">Switch between Mombasa, Nairobi and Naivasha, any date</p>
              </Link>
            </div>
          </section>
        )}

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
