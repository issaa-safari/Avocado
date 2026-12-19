import type { Metadata } from "next";
import Link from "next/link";
import { AppHeader } from "@/components/app-header";
import { requirePerm } from "@/lib/auth";
import { todayISO } from "@/lib/dates";
import { hoursText, shortTime, siteName } from "@/lib/gps";
import { monthLabel, statementTotals, whoseText } from "@/lib/statement";
import { ALL_SITES, MONTH_RE, loadStatement } from "@/lib/statement-data";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Waiting-time statement" };

/** Monthly statement per client: visits, hours on site, hours over the free time; PDF and Excel. */
export default async function StatementPage({ searchParams }: PageProps<"/control/statement">) {
  const profile = await requirePerm("dashboard", "users");
  const sp = await searchParams;
  const supabase = await createClient();
  const thisMonth = todayISO().slice(0, 7);
  const month = typeof sp.month === "string" && MONTH_RE.test(sp.month) ? sp.month : thisMonth;

  // clients with at least one geofence linked
  const { data: links } = await supabase.from("client_geofences").select("client_id, clients(id, name)");
  const clients = [
    ...new Map(
      (links ?? [])
        .map((l) => (Array.isArray(l.clients) ? l.clients[0] : l.clients) as { id: string; name: string } | null)
        .filter((c): c is { id: string; name: string } => !!c)
        .map((c) => [c.id, c]),
    ).values(),
  ].sort((a, b) => a.name.localeCompare(b.name));
  const client = typeof sp.client === "string" && (sp.client === ALL_SITES || clients.some((c) => c.id === sp.client)) ? sp.client : (clients[0]?.id ?? ALL_SITES);

  const s = await loadStatement(supabase, { client, month, by: profile.full_name });
  const t = statementTotals(s?.rows ?? []);
  const q = new URLSearchParams({ client, month });

  return (
    <>
      <AppHeader profile={profile} />
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 pt-4 pb-24">
        <Link href="/control" className="text-sm text-brand-700 underline">
          ← Control
        </Link>
        <h1 className="mt-1 text-xl font-bold">Waiting-time statement</h1>
        <form className="mt-3 flex flex-wrap items-end gap-3" action="/control/statement">
          <div className="min-w-48 flex-1">
            <label className="label" htmlFor="st-client">
              Client
            </label>
            <select id="st-client" name="client" className="input py-2" defaultValue={client}>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
              <option value={ALL_SITES}>All customer sites</option>
            </select>
          </div>
          <div className="min-w-36 flex-1">
            <label className="label" htmlFor="st-month">
              Month
            </label>
            <input id="st-month" name="month" type="month" className="input py-2" defaultValue={month} max={thisMonth} />
          </div>
          <button className="btn-secondary min-h-10 py-2">Show</button>
        </form>
        {!clients.length && (
          <p className="mt-2 text-sm text-amber-800">
            No customer geofence is linked to a client yet. Link them in Master data → Sites and clients.
          </p>
        )}

        {s && (
          <section className="card mt-4" aria-label="Statement">
            <h2 className="font-bold">
              {s.client} · {monthLabel(month)}
            </h2>
            <p className="text-sm text-slate-600">
              {t.visits} {t.visits === 1 ? "visit" : "visits"} · {hoursText(t.hours)} on site · <strong>{hoursText(t.over)} over the free time</strong> ({t.visitsOver}{" "}
              {t.visitsOver === 1 ? "visit" : "visits"}){s.freeHours != null ? ` · free time ${hoursText(s.freeHours)} per visit` : ""}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {s.all
                ? "Every customer visit, with whose it was. Only visits that count for waiting have hours over."
                : "Visits charged to this client: from the truck's job that day, the site's only client, or a confirmed choice. Each visit counts once."}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <a className="btn-primary min-h-10 py-2" href={`/control/statement/export?format=pdf&${q}`}>
                Download PDF
              </a>
              <a className="btn-secondary min-h-10 py-2" href={`/control/statement/export?format=xlsx&${q}`}>
                Download Excel
              </a>
            </div>
            {s.rows.length > 0 ? (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-slate-500">
                      <th className="px-2 py-1">Truck</th>
                      <th className="px-2 py-1">Site</th>
                      {s.all && <th className="px-2 py-1">Whose</th>}
                      <th className="px-2 py-1">Arrived – left</th>
                      <th className="px-2 py-1 text-right">On site</th>
                      <th className="px-2 py-1 text-right">Over</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.rows.map((r) => (
                      <tr key={r.id} className={`border-t border-slate-100 ${r.over > 0 ? "text-amber-900" : ""}`}>
                        <td className="px-2 py-1 font-semibold">{r.plate}</td>
                        <td className="px-2 py-1">{siteName(r.site)}</td>
                        {s.all && <td className="px-2 py-1 text-xs">{whoseText(r)}</td>}
                        <td className="px-2 py-1 whitespace-nowrap">
                          {shortTime(r.arrived_at, new Date(0))} – {r.ongoing ? "still there" : shortTime(r.left_at, new Date(0))}
                        </td>
                        <td className="px-2 py-1 text-right">{hoursText(r.hours)}</td>
                        <td className="px-2 py-1 text-right font-semibold">{r.over > 0 ? hoursText(r.over) : "–"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="mt-3 text-sm text-slate-600">No visits this month.</p>
            )}
            {s.queue.length > 0 && (
              <div className="mt-4" data-testid="statement-queue">
                <h3 className="text-sm font-bold">Queue outside the gate (not charged)</h3>
                <p className="text-xs text-slate-600">
                  {s.queue.length} {s.queue.length === 1 ? "visit" : "visits"} · {hoursText(s.queue.reduce((n, r) => n + r.hours, 0))} in the queue. Shown apart from the time inside.
                </p>
                <ul className="mt-1 text-sm">
                  {s.queue.map((r) => (
                    <li key={r.id} className="border-t border-slate-100 py-1">
                      <span className="font-semibold">{r.plate}</span> · {siteName(r.site)} · {shortTime(r.arrived_at, new Date(0))} –{" "}
                      {r.ongoing ? "still there" : shortTime(r.left_at, new Date(0))} · {hoursText(r.hours)}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        )}
      </main>
    </>
  );
}
