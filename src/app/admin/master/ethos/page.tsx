import type { Metadata } from "next";
import Link from "next/link";
import { AppHeader } from "@/components/app-header";
import { requirePerm } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { DriversTab, OwnersTab, TrailersTab, type DriverRow, type NameRow, type OpsDriver, type TrailerRow } from "./mapping";

export const metadata: Metadata = { title: "Ethos names" };

const TABS = [
  ["owners", "Cargo owners"],
  ["drivers", "Drivers"],
  ["trailers", "Trailers"],
] as const;
type Tab = (typeof TABS)[number][0];

export default async function EthosNamesPage({ searchParams }: PageProps<"/admin/master/ethos">) {
  const profile = await requirePerm("master_data");
  const sp = await searchParams;
  const tab: Tab = TABS.some(([k]) => k === sp.tab) ? (sp.tab as Tab) : "owners";
  const show = sp.show === "all" || sp.show === "done" ? sp.show : "waiting";
  const supabase = await createClient();

  const [names, drivers, trailers, clients, opsDrivers, opsTrailers, bases] = await Promise.all([
    supabase.rpc("client_ethos_name_list"),
    supabase.rpc("ethos_driver_list"),
    supabase.rpc("ethos_trailer_list"),
    supabase.from("clients").select("id, name").eq("active", true).is("merged_into_id", null).order("name"),
    supabase.from("drivers").select("id, full_name, phone, base_id, driver_ethos_ids(ethos_id)").eq("active", true).is("merged_into_id", null).order("full_name"),
    supabase.from("trailers").select("id, plate").eq("active", true).is("merged_into_id", null).order("plate"),
    supabase.from("bases").select("id, name").order("sort_order"),
  ]);
  const error = names.error ?? drivers.error ?? trailers.error;
  const nameRows = (names.data ?? []) as NameRow[];
  const driverRows = (drivers.data ?? []) as DriverRow[];
  const trailerRows = (trailers.data ?? []) as TrailerRow[];
  const waiting = {
    owners: nameRows.filter((r) => r.kind === "pending").length,
    drivers: driverRows.filter((r) => !r.driver_id).length,
    trailers: trailerRows.filter((r) => !r.trailer_id).length,
  };
  const ops: OpsDriver[] = (opsDrivers.data ?? []).map((d) => ({
    id: d.id as string,
    name: d.full_name as string,
    phone: (d.phone as string | null) ?? null,
    base: (d.base_id as string | null) ?? null,
    ethosIds: ((d.driver_ethos_ids as { ethos_id: string }[] | null) ?? []).map((x) => x.ethos_id),
  }));
  const baseOpts = (bases.data ?? []).map((b) => ({ id: b.id as string, label: b.name as string }));

  return (
    <>
      <AppHeader profile={profile} wide />
      <main className="mx-auto w-full max-w-4xl flex-1 px-3 py-5 sm:px-4">
        <p className="text-sm">
          <Link href="/admin/master" className="text-brand-700 underline">
            ← Master data
          </Link>
        </p>
        <h1 className="mt-1 text-xl font-bold">Ethos names</h1>
        <p className="text-sm text-slate-600">
          Say which Ops client, driver or trailer each Ethos name is. Suggestions ignore capitals, spaces and punctuation; nothing is linked
          until you confirm it. New spellings from Ethos wait here.
        </p>
        {tab === "owners" && (
          <p className="mt-1 text-xs text-slate-500">
            Link a company once, whether Ethos has it as customer (payer) or consignee. Your own accounts, agents, hauliers, banks and
            &quot;To order&quot; are <b>Not a cargo owner</b>. A spelling that only adds &quot; - 1&quot;, &quot; - USD&quot; or &quot; KES AC&quot; follows
            the one without it automatically. The owner of each Job File: customer if it is a client, else the consignee (Job control →
            Cargo owners).
          </p>
        )}

        <nav aria-label="Lists" className="mt-3 flex flex-wrap gap-2">
          {TABS.map(([k, label]) => (
            <Link
              key={k}
              href={`/admin/master/ethos?tab=${k}`}
              aria-current={k === tab ? "page" : undefined}
              className={`rounded-lg px-3 py-2 text-sm font-semibold ${k === tab ? "bg-brand-700 text-white" : "border border-slate-300 bg-white text-slate-700"}`}
            >
              {label}
              {waiting[k] > 0 && <span className="ml-1.5 rounded-full bg-accent-500 px-1.5 text-xs text-brand-900">{waiting[k]}</span>}
            </Link>
          ))}
        </nav>
        <nav aria-label="Show" className="mt-2 flex gap-3 text-sm">
          {(["waiting", "done", "all"] as const).map((s) => (
            <Link
              key={s}
              href={`/admin/master/ethos?tab=${tab}&show=${s}`}
              aria-current={s === show ? "page" : undefined}
              className={s === show ? "font-semibold text-brand-800 underline" : "text-slate-600"}
            >
              {s === "waiting" ? "Waiting" : s === "done" ? "Done" : "All"}
            </Link>
          ))}
        </nav>

        {error && (
          <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
            {error.message}
          </p>
        )}

        {tab === "owners" && (
          <OwnersTab rows={nameRows} show={show} clients={(clients.data ?? []).map((c) => ({ id: c.id as string, label: c.name as string }))} />
        )}
        {tab === "drivers" && <DriversTab rows={driverRows} show={show} ops={ops} bases={baseOpts} />}
        {tab === "trailers" && (
          <TrailersTab rows={trailerRows} show={show} ops={(opsTrailers.data ?? []).map((t) => ({ id: t.id as string, label: t.plate as string }))} />
        )}
      </main>
    </>
  );
}
