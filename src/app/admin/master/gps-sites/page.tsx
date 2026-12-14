import type { Metadata } from "next";
import Link from "next/link";
import { AppHeader } from "@/components/app-header";
import { requirePerm } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { SiteRow } from "./site-row";

export const metadata: Metadata = { title: "GPS sites" };

const TYPE_LABEL: Record<string, string> = { customer: "customer", loading: "loading", yard: "yard / port", border: "border" };

/** Which client each Wialon customer geofence belongs to (for waiting time and the monthly statement). */
export default async function GpsSitesPage() {
  const profile = await requirePerm("master_data");
  const supabase = await createClient();
  const [sites, links, clients] = await Promise.all([
    supabase.from("gps_geofences").select("wialon_id, name, site_type").in("site_type", ["customer", "loading"]).order("name"),
    supabase.from("client_geofences").select("wialon_geofence_id, client_id"),
    supabase.from("clients").select("id, name").eq("active", true).is("merged_into_id", null).order("name"),
  ]);
  const linked = new Map((links.data ?? []).map((l) => [Number(l.wialon_geofence_id), l.client_id as string]));

  return (
    <>
      <AppHeader profile={profile} />
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 pt-4 pb-24">
        <Link href="/admin/master?list=client" className="text-sm text-brand-700 underline">
          ← Clients
        </Link>
        <h1 className="mt-1 text-xl font-bold">GPS sites</h1>
        <p className="text-sm text-slate-600">
          Customer geofences from Wialon. Link each to its client: waiting time uses that client&apos;s free hours, and the monthly
          statement lists the client&apos;s visits. New geofences appear here after the next GPS update.
        </p>
        <ul className="card mt-4">
          {(sites.data ?? []).map((s) => (
            <SiteRow
              key={s.wialon_id}
              geofence={Number(s.wialon_id)}
              name={s.name}
              type={TYPE_LABEL[s.site_type] ?? s.site_type}
              clientId={linked.get(Number(s.wialon_id)) ?? ""}
              clients={(clients.data ?? []).map((c) => ({ id: c.id, name: c.name }))}
            />
          ))}
          {!(sites.data ?? []).length && <li className="text-sm text-slate-600">No GPS sites yet.</li>}
        </ul>
      </main>
    </>
  );
}
