import type { Metadata } from "next";
import Link from "next/link";
import { AppHeader } from "@/components/app-header";
import { requirePerm } from "@/lib/auth";
import { LISTS, SELECT, listFor, type MasterRow } from "@/lib/master";
import { createClient } from "@/lib/supabase/server";
import { MasterEditor } from "./master-editor";

export const metadata: Metadata = { title: "Master data" };

export default async function MasterPage({ searchParams }: PageProps<"/admin/master">) {
  const profile = await requirePerm("master_data");
  const sp = await searchParams;
  const list = listFor(sp.list);
  const supabase = await createClient();

  const [rowsRes, bases, drivers, trailers, ...review] = await Promise.all([
    supabase.from(list.table).select(SELECT[list.kind]).is("merged_into_id", null).order(list.nameCol).limit(5000),
    supabase.from("bases").select("id, name").order("sort_order"),
    list.kind === "truck"
      ? supabase.from("drivers").select("id, full_name").eq("active", true).is("merged_into_id", null).order("full_name")
      : Promise.resolve({ data: [] }),
    list.kind === "truck"
      ? supabase.from("trailers").select("id, plate").eq("active", true).is("merged_into_id", null).order("plate")
      : Promise.resolve({ data: [] }),
    ...LISTS.map((l) =>
      supabase.from(l.table).select("id", { count: "exact", head: true }).eq("added_by_staff", true).is("merged_into_id", null),
    ),
  ]);
  const rows: MasterRow[] = ((rowsRes.data ?? []) as unknown as Record<string, unknown>[]).map((r) => ({
    ...(r as unknown as MasterRow),
    name: String(r[list.nameCol]),
  }));
  const counts = Object.fromEntries(LISTS.map((l, i) => [l.kind, review[i].count ?? 0]));

  return (
    <>
      <AppHeader profile={profile} wide />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6">
        <h1 className="text-xl font-bold">Master data</h1>
        <p className="text-sm text-slate-600">
          Trucks, drivers and the other lists used on the allocation and shift reports. Check values staff added, fix spelling, and merge
          duplicates.
        </p>

        <nav aria-label="Lists" className="mt-4 flex flex-wrap gap-2">
          {LISTS.map((l) => (
            <Link
              key={l.kind}
              href={`/admin/master?list=${l.kind}`}
              aria-current={l.kind === list.kind ? "page" : undefined}
              className={`rounded-lg px-3 py-2 text-sm font-semibold ${
                l.kind === list.kind ? "bg-brand-700 text-white" : "border border-slate-300 bg-white text-slate-700"
              }`}
            >
              {l.title}
              {counts[l.kind] > 0 && (
                <span className="ml-1.5 rounded-full bg-accent-500 px-1.5 text-xs text-brand-900" title={`${counts[l.kind]} to check`}>
                  {counts[l.kind]}
                </span>
              )}
            </Link>
          ))}
        </nav>

        <p className="mt-3 text-sm">
          <Link href="/admin/master/ethos" className="font-semibold text-brand-700 underline" data-testid="ethos-names-link">
            Ethos names: cargo owners, drivers and trailers →
          </Link>
        </p>

        {list.kind === "client" && (
          <p className="mt-3 text-sm">
            <Link href="/admin/master/gps-sites" className="font-semibold text-brand-700 underline">
              GPS sites: link Wialon customer geofences to clients →
            </Link>
          </p>
        )}

        {rowsRes.error && (
          <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
            {rowsRes.error.message}
          </p>
        )}

        <MasterEditor
          key={list.kind}
          list={list}
          rows={rows}
          bases={(bases.data ?? []).map((b) => ({ id: b.id as string, label: b.name as string }))}
          drivers={(drivers.data ?? []).map((d) => ({ id: d.id as string, label: (d as { full_name: string }).full_name }))}
          trailers={(trailers.data ?? []).map((t) => ({ id: t.id as string, label: (t as { plate: string }).plate }))}
          initialReview={sp.review === "1" || (sp.review === undefined && counts[list.kind] > 0)}
        />
      </main>
    </>
  );
}
