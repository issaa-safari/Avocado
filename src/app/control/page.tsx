import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { AppHeader } from "@/components/app-header";
import { requirePerm } from "@/lib/auth";
import { formatDate, todayISO } from "@/lib/dates";
import { controlData } from "@/lib/gps-data";
import { VISIT_STATUS } from "@/lib/sites";
import { hoursText, kmText, mapLink, shortTime, siteName, waitingText } from "@/lib/gps";
import { myBases } from "@/lib/permissions";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Control" };

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const WEEKDAY = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" });

function Section({ title, help, count, children }: { title: string; help: string; count: number; children: ReactNode }) {
  return (
    <section className="card mt-4" aria-label={title}>
      <h2 className="flex items-center justify-between gap-2 text-base font-bold">
        {title}
        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${count ? "bg-amber-100 text-amber-900" : "bg-green-100 text-green-800"}`}>
          {count || "✓ none"}
        </span>
      </h2>
      <p className="text-xs text-slate-500">{help}</p>
      {count > 0 && <div className="mt-2 overflow-x-auto">{children}</div>}
    </section>
  );
}

const th = "px-2 py-1 text-left text-xs font-semibold text-slate-500";
const td = "px-2 py-1 align-top";

/** GPS control for managers: per base and day, what needs a look. */
export default async function ControlPage({ searchParams }: PageProps<"/control">) {
  const profile = await requirePerm("dashboard", "users");
  const sp = await searchParams;
  const supabase = await createClient();
  const today = todayISO();
  const date = typeof sp.date === "string" && ISO.test(sp.date) && sp.date <= today ? sp.date : today;

  const { data: allBases } = await supabase.from("bases").select("id, name").eq("active", true).order("sort_order");
  const bases = myBases(profile, allBases ?? []);
  const base = bases.find((b) => b.id === sp.base)?.id ?? (profile.all_bases ? null : (bases[0]?.id ?? null));
  const d = await controlData(supabase, { date, today, base });
  const baseName = (id: string | null) => (allBases ?? []).find((b) => b.id === id)?.name ?? "No base";
  const showBase = !base;
  const plate = (t: { plate: string; base_id: string | null }) => (
    <>
      <span className="font-semibold">{t.plate}</span>
      {showBase && <span className="block text-xs text-slate-500">{baseName(t.base_id)}</span>}
    </>
  );

  return (
    <>
      <AppHeader profile={profile} />
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 pt-4 pb-24">
        <div className="flex items-center justify-between gap-2">
          <h1 className="text-xl font-bold">Control</h1>
          <span className="flex flex-wrap justify-end gap-x-3 gap-y-1">
            <Link href="/gaps" className="text-sm font-semibold text-brand-700 underline">
              Geofence gaps
            </Link>
            <Link href="/control/statement" className="text-sm font-semibold text-brand-700 underline">
              Client waiting-time statement
            </Link>
          </span>
        </div>
        <form className="mt-3 flex flex-wrap items-end gap-3" action="/control">
          <div className="min-w-40 flex-1">
            <label className="label" htmlFor="ctl-date">
              Date <span className="font-normal text-slate-500">· {WEEKDAY.format(new Date(`${date}T00:00:00Z`))} {formatDate(date)}</span>
            </label>
            <input id="ctl-date" name="date" type="date" className="input py-2" defaultValue={date} max={today} />
          </div>
          <div className="min-w-32 flex-1">
            <label className="label" htmlFor="ctl-base">
              Base
            </label>
            <select id="ctl-base" name="base" className="input py-2" defaultValue={base ?? ""}>
              {profile.all_bases && <option value="">All bases</option>}
              {bases.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
          <button className="btn-secondary min-h-10 py-2">Show</button>
        </form>
        <p className="mt-2 text-xs text-slate-500">
          {d.synced
            ? d.synced.ok
              ? `GPS from Wialon, updated ${shortTime(d.synced.at)}.`
              : `⚠ The last GPS update failed (${shortTime(d.synced.at)}): ${d.synced.error ?? "unknown error"}.`
            : "No GPS data yet."}{" "}
          Trucks without a GPS unit are not checked.
        </p>

        <Section title="Waiting time exceeded" help="Customer visits longer than the client's free hours (3 h unless set in Master data)." count={d.waiting.length}>
          <ul className="space-y-1 text-sm">
            {d.waiting.map((v) => (
              <li key={v.id}>
                {waitingText({ plate: v.plate, site: v.client ?? v.site, hours: v.hours, over: v.over, ongoing: v.ongoing })}
                <span className="block text-xs text-slate-500">
                  {siteName(v.site)} · {shortTime(v.arrived_at)}–{v.ongoing ? "now" : shortTime(v.left_at)} · free {hoursText(v.free_hours)}
                  {v.client ? "" : ` · ${VISIT_STATUS[v.status].label.toLowerCase()}`}
                </span>
              </li>
            ))}
          </ul>
        </Section>

        <Section title="Moved with no allocation" help="Over 20 km that day but not on any allocation." count={d.moved.length}>
          <table className="w-full text-sm">
            <tbody>
              {d.moved.map((t) => (
                <tr key={t.truck_id} className="border-t border-slate-100">
                  <td className={td}>{plate(t)}</td>
                  <td className={`${td} text-right`}>{kmText(t.km)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        <Section
          title="Allocated but didn't move"
          help={date === today ? "On an allocation, under 2 km (checked from 12:00)." : "On an allocation, under 2 km all day."}
          count={d.idle.length}
        >
          <table className="w-full text-sm">
            <tbody>
              {d.idle.map((t) => (
                <tr key={t.truck_id} className="border-t border-slate-100">
                  <td className={td}>{plate(t)}</td>
                  <td className={`${td} text-right`}>{kmText(t.km)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        <Section title="Tracker silent over 6 hours" help="No GPS position for more than 6 hours." count={d.silent.length}>
          <table className="w-full text-sm">
            <tbody>
              {d.silent.map((t) => (
                <tr key={t.truck_id} className="border-t border-slate-100">
                  <td className={td}>{plate(t)}</td>
                  <td className={td}>{t.at ? `last seen ${shortTime(t.at)}${t.place ? ` · ${t.place}` : ""}` : "never seen"}</td>
                  <td className={`${td} text-right whitespace-nowrap`}>{t.hours == null ? "" : t.hours >= 48 ? `${Math.floor(t.hours / 24)} days` : hoursText(t.hours)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        <Section title="Speeding" help="Times over 80 km/h, and over 100 km/h." count={d.speeding.length}>
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className={th}>Truck</th>
                <th className={`${th} text-right`}>Over 80</th>
                <th className={`${th} text-right`}>Over 100</th>
                <th className={th}>Top speed</th>
              </tr>
            </thead>
            <tbody>
              {d.speeding.map((s) => (
                <tr key={s.truck_id} className="border-t border-slate-100">
                  <td className={td}>{plate(s)}</td>
                  <td className={`${td} text-right`}>{s.over80}</td>
                  <td className={`${td} text-right ${s.over100 ? "font-bold text-red-700" : ""}`}>{s.over100}</td>
                  <td className={td}>
                    {s.top} km/h at {shortTime(s.at)}
                    {s.place && <span className="block text-xs text-slate-500">{s.place}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        <Section title="Stops over 2 hours outside geofences" help="Parked 2 hours or more away from any known site." count={d.stops.length}>
          <table className="w-full text-sm">
            <tbody>
              {d.stops.map((s) => (
                <tr key={`${s.truck_id}-${s.started_at}`} className="border-t border-slate-100">
                  <td className={td}>{plate(s)}</td>
                  <td className={td}>
                    {shortTime(s.started_at)}–{shortTime(s.ended_at)}
                    {s.place && (
                      <span className="block text-xs text-slate-500">
                        {s.lat != null && s.lon != null ? (
                          <a href={mapLink(s.lat, s.lon)} target="_blank" rel="noreferrer" className="underline">
                            {s.place}
                          </a>
                        ) : (
                          s.place
                        )}
                      </span>
                    )}
                  </td>
                  <td className={`${td} text-right`}>{hoursText(s.hours)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        <Section title="Client visits over 8 hours" help="At a customer site for more than 8 hours." count={d.longVisits.length}>
          <table className="w-full text-sm">
            <tbody>
              {d.longVisits.map((v) => (
                <tr key={v.id} className="border-t border-slate-100">
                  <td className={td}>
                    <span className="font-semibold">{v.plate}</span>
                  </td>
                  <td className={td}>
                    {v.client ?? siteName(v.site)}
                    <span className="block text-xs text-slate-500">
                      {shortTime(v.arrived_at)}–{v.ongoing ? "now" : shortTime(v.left_at)}
                      {!v.client && ` · ${VISIT_STATUS[v.status].label}`}
                      {v.role === "queue" && " · queue outside the gate"}
                    </span>
                  </td>
                  <td className={`${td} text-right`}>{hoursText(v.hours)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      </main>
    </>
  );
}
