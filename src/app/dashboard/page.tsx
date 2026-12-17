import type { Metadata } from "next";
import Link from "next/link";
import { AppHeader } from "@/components/app-header";
import { ColumnChart, RankChart } from "@/components/charts";
import { NoGps } from "@/components/no-gps";
import { requirePerm } from "@/lib/auth";
import {
  FLAGS,
  FLAG_HELP,
  FLAG_LABEL,
  RANGES,
  flagCounts,
  fleetSummary,
  idleText,
  isFlag,
  parseRange,
  rangeStart,
  type FleetRow,
  type Trends,
} from "@/lib/dashboard";
import { formatDate, todayISO } from "@/lib/dates";
import { summaryText } from "@/lib/shift";
import { createClient } from "@/lib/supabase/server";
import { waitingRows } from "@/lib/gps-data";
import { hoursText, shortTime, siteName, waitingText } from "@/lib/gps";

export const metadata: Metadata = { title: "Dashboard" };

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const WEEKDAY = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" });
const dayLabel = (iso: string) => `${WEEKDAY.format(new Date(`${iso}T00:00:00Z`))} ${formatDate(iso)}`;
const dayShort = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

const FLAG_STYLE: Record<string, string> = {
  no_shift_report: "bg-amber-100 text-amber-900",
  allocated_zero_trips: "bg-orange-100 text-orange-900",
  trips_not_allocated: "bg-red-100 text-red-900",
  moving_unallocated: "bg-red-100 text-red-900",
  on_road: "bg-sky-100 text-sky-900",
  idle: "bg-slate-200 text-slate-800",
};

export default async function DashboardPage({ searchParams }: PageProps<"/dashboard">) {
  const profile = await requirePerm("dashboard");
  const sp = await searchParams;
  const supabase = await createClient();
  const today = todayISO();
  const date = typeof sp.date === "string" && ISO.test(sp.date) && sp.date <= today ? sp.date : today;
  const range = parseRange(sp.range);
  const flag = isFlag(sp.flag) ? sp.flag : null;

  const { data: bases } = await supabase.from("bases").select("id, name").eq("active", true).order("sort_order");
  const base = (bases ?? []).find((b) => b.id === sp.base)?.id ?? null;
  const baseName = (id: string | null) => (bases ?? []).find((b) => b.id === id)?.name ?? id ?? "";

  const [fleet, trends, noGpsRows, waiting] = await Promise.all([
    supabase.rpc("fleet_status", { p_date: date, p_base: base }),
    supabase.rpc("dashboard_trends", { p_from: rangeStart(date, range), p_to: date, p_base: base }),
    supabase.from("trucks").select("id").is("wialon_unit_id", null),
    waitingRows(supabase, { from: date, to: date, base, onlyOver: true }),
  ]);
  waiting.sort((a, b) => b.over - a.over);
  const noGps = new Set((noGpsRows.data ?? []).map((r) => r.id as string));
  const error = fleet.error?.message ?? trends.error?.message;
  const rows = (fleet.data ?? []) as FleetRow[];
  const t = (trends.data ?? { days: [], trucks: [], clients: [] }) as Trends;
  const counts = flagCounts(rows);
  const sum = fleetSummary(rows);
  const shown = flag ? rows.filter((r) => r.flags.includes(flag)) : rows;
  // flagged trucks first, then by plate
  shown.sort((a, b) => Number(b.flags.length > 0) - Number(a.flags.length > 0) || a.plate.localeCompare(b.plate));

  const link = (o: Record<string, string | null>) => {
    const q = new URLSearchParams();
    const all = { date: date === today ? null : date, base, range: range === 14 ? null : String(range), flag, ...o };
    for (const [k, v] of Object.entries(all)) if (v) q.set(k, v);
    const s = q.toString();
    return `/dashboard${s ? `?${s}` : ""}`;
  };
  const days = (k: keyof Trends["days"][number]) =>
    t.days.map((d) => ({ key: d.date, label: dayLabel(d.date), short: dayShort(d.date), value: Number(d[k]) }));

  return (
    <>
      <AppHeader profile={profile} wide />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h1 className="text-xl font-bold">Dashboard</h1>
          <Link href="/history" className="text-sm font-medium text-brand-700">
            Search history and export →
          </Link>
        </div>

        <form className="mt-4 flex flex-wrap items-end gap-3" action="/dashboard">
          <div>
            <label className="label" htmlFor="date">
              Day
            </label>
            <input className="input" type="date" id="date" name="date" defaultValue={date} max={today} />
          </div>
          <div>
            <label className="label" htmlFor="base">
              Base
            </label>
            <select className="input" id="base" name="base" defaultValue={base ?? ""}>
              <option value="">All bases</option>
              {(bases ?? []).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="range">
              Trends for
            </label>
            <select className="input" id="range" name="range" defaultValue={String(range)}>
              {RANGES.map((r) => (
                <option key={r} value={r}>
                  Last {r} days
                </option>
              ))}
            </select>
          </div>
          <button className="btn-primary">Show</button>
        </form>

        {error && (
          <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
            {error}
          </p>
        )}

        <section aria-label="Summary" className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ["Trucks", sum.trucks],
            ["Allocated", sum.allocated],
            ["Worked (trips)", sum.working],
            ["Trips", sum.trips],
          ].map(([k, v]) => (
            <div key={k} className="card">
              <p className="text-sm text-slate-500">{k}</p>
              <p className="text-2xl font-bold tabular-nums">{v}</p>
            </div>
          ))}
        </section>

        {waiting.length > 0 && (
          <section aria-label="Waiting time exceeded" className="mt-6 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-950">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="font-semibold">Waiting time exceeded ({waiting.length})</h2>
              <Link href={`/control?date=${date}${base ? `&base=${base}` : ""}`} className="text-sm font-medium text-brand-700">
                GPS control →
              </Link>
            </div>
            <ul className="mt-1 space-y-0.5 text-sm">
              {waiting.map((v) => (
                <li key={v.id}>
                  {waitingText({ plate: v.plate, site: v.client ?? v.site, hours: v.hours, over: v.over, ongoing: v.ongoing })}
                  <span className="text-xs text-amber-800">
                    {" "}
                    · {siteName(v.site)} from {shortTime(v.arrived_at)} · free {hoursText(v.free_hours)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section aria-labelledby="fleet-h" className="mt-8">
          <h2 id="fleet-h" className="text-lg font-semibold">
            Fleet on {dayLabel(date)}
            {base ? ` · ${baseName(base)}` : ""}
          </h2>
          <nav aria-label="Flags" className="mt-3 flex flex-wrap gap-2">
            <Link
              href={link({ flag: null })}
              aria-current={!flag ? "true" : undefined}
              className={`rounded-full border px-3 py-1.5 text-sm ${!flag ? "border-brand-700 bg-brand-700 text-white" : "border-slate-300 bg-white"}`}
            >
              All trucks ({rows.length})
            </Link>
            {FLAGS.map((f) => (
              <Link
                key={f}
                href={link({ flag: f })}
                title={FLAG_HELP[f]}
                aria-current={flag === f ? "true" : undefined}
                className={`rounded-full border px-3 py-1.5 text-sm ${flag === f ? "border-brand-700 bg-brand-700 text-white" : "border-slate-300 bg-white"}`}
              >
                {FLAG_LABEL[f]} ({counts[f]})
              </Link>
            ))}
          </nav>
          {flag && <p className="mt-2 text-sm text-slate-600">{FLAG_HELP[flag]}</p>}

          {!shown.length ? (
            <p className="mt-4 text-sm text-slate-500">{flag ? "No trucks with this flag. 👍" : "No trucks."}</p>
          ) : (
            <div className="mt-3 overflow-x-auto rounded-xl border border-slate-200 bg-white">
              <table className="w-full min-w-[56rem] text-sm">
                <thead className="bg-slate-50 text-left text-slate-600">
                  <tr>
                    <th className="px-3 py-2 font-medium">Truck</th>
                    <th className="px-3 py-2 font-medium">Job</th>
                    <th className="px-3 py-2 font-medium">Route</th>
                    <th className="px-3 py-2 font-medium">Driver · Trailer</th>
                    <th className="px-3 py-2 font-medium">Status</th>
                    <th className="px-3 py-2 font-medium">Reported</th>
                    <th className="px-3 py-2 font-medium">Flags</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.truck_id} className="border-t border-slate-100 align-top">
                      <td className="px-3 py-2">
                        <Link href={`/history?truck=${r.plate}&from=${date}&to=${date}`} className="font-semibold text-brand-700">
                          {r.plate}
                        </Link>
                        <NoGps show={noGps.has(r.truck_id)} />
                        <span className="block text-xs text-slate-500">
                          {baseName(r.alloc_base_id ?? r.truck_base_id)}
                          {r.alloc_base_id && r.truck_base_id && r.alloc_base_id !== r.truck_base_id ? ` (from ${baseName(r.truck_base_id)})` : ""}
                          {r.ownership === "hired" ? " · hired" : ""}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        {r.job_id ? (
                          <>
                            {r.client ?? "No client"}
                            {r.vessel ? ` · ${r.vessel}` : ""}
                            <span className="block text-xs text-slate-500">{r.job_type ?? ""}</span>
                          </>
                        ) : (
                          <span className="text-slate-400">Not allocated</span>
                        )}
                      </td>
                      <td className="px-3 py-2">{r.from_place || r.to_place ? `${r.from_place ?? "?"} → ${r.to_place ?? "?"}` : ""}</td>
                      <td className="px-3 py-2">
                        {r.driver ?? ""}
                        {r.trailer && <span className="block text-xs text-slate-500">{r.trailer}</span>}
                      </td>
                      <td className="px-3 py-2">{r.status ?? ""}</td>
                      <td className="px-3 py-2 tabular-nums">
                        {r.report_lines ? summaryText(r.trips, r.units, r.unit_type) : <span className="text-slate-400">—</span>}
                        {r.shifts.length > 0 && <span className="block text-xs text-slate-500">{r.shifts.join(", ")} shift</span>}
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap gap-1">
                          {r.flags.map((f) => (
                            <span key={f} className={`rounded-full px-2 py-0.5 text-xs font-medium ${FLAG_STYLE[f]}`}>
                              {f === "idle" ? idleText(r) : FLAG_LABEL[f]}
                            </span>
                          ))}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section aria-labelledby="trends-h" className="mt-10">
          <h2 id="trends-h" className="text-lg font-semibold">
            Trends, {formatDate(rangeStart(date, range))} – {formatDate(date)}
            {base ? ` · ${baseName(base)}` : ""}
          </h2>
          <div className="mt-3 grid gap-4 lg:grid-cols-2">
            <ColumnChart title="Trips per day" data={days("trips")} unit="trips" valueLabel="Trips" />
            <ColumnChart title="Idle trucks per day" data={days("idle")} unit="idle trucks" valueLabel="Idle trucks" summary="average" />
            <ColumnChart title="Trucks allocated per day" data={days("allocated")} unit="trucks" valueLabel="Trucks" summary="average" />
            <ColumnChart title="Changes of plan per day" data={days("replaced")} unit="trucks replaced" valueLabel="Replaced" />
            <RankChart
              title="Trips per truck"
              rows={t.trucks.map((r) => ({ label: r.plate, value: r.trips, note: `${r.days} day${r.days === 1 ? "" : "s"}` }))}
              unit="trips"
              empty="No trips in this period."
            />
            <RankChart
              title="Trips per client"
              rows={t.clients.map((r) => ({ label: r.client, value: r.trips }))}
              unit="trips"
              empty="No trips in this period."
            />
          </div>
        </section>
      </main>
    </>
  );
}
