import type { Metadata } from "next";
import Link from "next/link";
import { AppHeader } from "@/components/app-header";
import { requireRole } from "@/lib/auth";
import { todayISO } from "@/lib/dates";
import { cellText, columnsFor, filtersToQuery, parseFilters, type HistoryKind } from "@/lib/history";
import { PAGE_ROWS, searchHistory } from "@/lib/history-data";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "History" };

// Columns shown on screen (the export has them all).
const SCREEN: Record<HistoryKind, string[]> = {
  trips: ["date", "shift", "base", "truck", "driver", "client", "trips", "units", "unit_type", "container_no", "dn_or_gate_pass", "weight_t", "remarks", "on_allocation"],
  allocations: ["date", "base", "truck", "driver", "trailer", "job_type", "client", "vessel", "from_place", "to_place", "job_status", "plan", "remarks"],
};

export default async function HistoryPage({ searchParams }: PageProps<"/history">) {
  const profile = await requireRole("admin", "manager");
  const sp = await searchParams;
  const today = todayISO();
  const f = parseFilters(sp, today);
  const supabase = await createClient();

  const [{ data: bases }, result] = await Promise.all([
    supabase.from("bases").select("id, name").eq("active", true).order("sort_order"),
    searchHistory(supabase, f),
  ]);
  const cols = columnsFor(f.kind).filter((c) => SCREEN[f.kind].includes(c.key));
  const tab = (k: HistoryKind) => `/history?${filtersToQuery({ ...f, kind: k })}`;

  return (
    <>
      <AppHeader profile={profile} wide />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h1 className="text-xl font-bold">History</h1>
          <Link href="/dashboard" className="text-sm font-medium text-brand-700">
            ← Dashboard
          </Link>
        </div>

        <nav aria-label="What to search" className="mt-4 flex gap-2">
          {(["trips", "allocations"] as const).map((k) => (
            <Link
              key={k}
              href={tab(k)}
              aria-current={f.kind === k ? "page" : undefined}
              className={`rounded-lg px-4 py-2 font-semibold ${f.kind === k ? "bg-brand-700 text-white" : "border border-slate-300 bg-white text-slate-700"}`}
            >
              {k === "trips" ? "Trips (shift reports)" : "Allocations"}
            </Link>
          ))}
        </nav>

        <form action="/history" className="mt-4 grid gap-3 sm:grid-cols-4">
          <input type="hidden" name="kind" value={f.kind} />
          <div>
            <label className="label" htmlFor="from">From</label>
            <input className="input" type="date" id="from" name="from" defaultValue={f.from} />
          </div>
          <div>
            <label className="label" htmlFor="to">To</label>
            <input className="input" type="date" id="to" name="to" defaultValue={f.to} />
          </div>
          <div>
            <label className="label" htmlFor="base">Base</label>
            <select className="input" id="base" name="base" defaultValue={f.base ?? ""}>
              <option value="">All bases</option>
              {(bases ?? []).map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="truck">Truck</label>
            <input className="input" id="truck" name="truck" defaultValue={f.truck} placeholder="KDX566S" autoCapitalize="characters" />
          </div>
          <div>
            <label className="label" htmlFor="driver">Driver</label>
            <input className="input" id="driver" name="driver" defaultValue={f.driver} />
          </div>
          <div>
            <label className="label" htmlFor="client">Client</label>
            <input className="input" id="client" name="client" defaultValue={f.client} />
          </div>
          <div className="sm:col-span-2">
            <label className="label" htmlFor="q">{f.kind === "trips" ? "DN / gate pass, container or remarks" : "Remarks, job note or vessel"}</label>
            <input className="input" id="q" name="q" defaultValue={f.q} />
          </div>
          <div className="flex flex-wrap gap-2 sm:col-span-4">
            <button className="btn-primary">Search</button>
            <Link href={`/history?kind=${f.kind}`} className="btn-secondary">Clear</Link>
          </div>
        </form>

        {result.error ? (
          <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{result.error}</p>
        ) : (
          <>
            <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-slate-600" role="status">
                {result.count === 0
                  ? "Nothing found."
                  : result.count > PAGE_ROWS
                    ? `Showing the newest ${PAGE_ROWS} of ${result.count} rows. Download to get them all.`
                    : `${result.count} row${result.count === 1 ? "" : "s"}.`}
              </p>
              {result.count > 0 && (
                <div className="flex gap-2">
                  <a className="btn-secondary" href={`/history/export?${filtersToQuery(f, { format: "xlsx" })}`}>Download Excel</a>
                  <a className="btn-secondary" href={`/history/export?${filtersToQuery(f, { format: "csv" })}`}>Download CSV</a>
                </div>
              )}
            </div>

            {result.rows.length > 0 && (
              <div className="mt-3 overflow-x-auto rounded-xl border border-slate-200 bg-white">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-left text-slate-600">
                    <tr>
                      {cols.map((c) => (
                        <th key={c.key} className={`whitespace-nowrap px-3 py-2 font-medium ${c.type === "number" ? "text-right" : ""}`}>{c.label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result.rows.map((r) => (
                      <tr key={String(r.id)} className={`border-t border-slate-100 ${r.plan === "replaced" ? "text-slate-400 line-through" : ""}`}>
                        {cols.map((c) => (
                          <td key={c.key} className={`px-3 py-2 ${c.type === "number" ? "text-right tabular-nums" : ""} ${c.key === "date" || c.key === "truck" ? "whitespace-nowrap" : ""}`}>
                            {cellText(c, r[c.key])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </main>
    </>
  );
}
