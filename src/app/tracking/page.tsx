import type { Metadata } from "next";
import Link from "next/link";
import { AppHeader } from "@/components/app-header";
import { requirePerm } from "@/lib/auth";
import { addDays, formatDateTime, todayISO } from "@/lib/dates";
import { waitingRows } from "@/lib/gps-data";
import { hoursText, mapLink, siteName } from "@/lib/gps";
import { can, myBases } from "@/lib/permissions";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Tracking workspace" };

const td = "px-2 py-2 align-top text-sm";
const th = "px-2 py-2 text-left text-xs font-semibold uppercase tracking-wide text-slate-500";

function Metric({ label, value, note, alert = false }: { label: string; value: number | string; note: string; alert?: boolean }) {
  return (
    <section className="card">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
      <p className={`mt-1 text-3xl font-bold tabular-nums ${alert && Number(value) > 0 ? "text-red-700" : "text-brand-800"}`}>{value}</p>
      <p className="mt-1 text-xs text-slate-500">{note}</p>
    </section>
  );
}

export default async function TrackingPage() {
  const profile = await requirePerm("tracking");
  const supabase = await createClient();
  const today = todayISO();
  const [{ data: allBases }, { data: allTrucks }, { data: positions }, { data: daily }, { data: sync }] = await Promise.all([
    supabase.from("bases").select("id, name").eq("active", true).order("sort_order"),
    supabase.from("trucks").select("id, plate, base_id, wialon_unit_id").eq("active", true).is("merged_into_id", null).order("plate"),
    supabase.from("gps_last_position").select("truck_id, at, lat, lon, place, speed"),
    supabase.from("gps_daily").select("truck_id, date, last_move").not("last_move", "is", null).order("date", { ascending: false }).range(0, 4999),
    supabase.from("gps_sync_log").select("at, ok, detail").neq("mode", "positions").order("at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  const bases = myBases(profile, allBases ?? []);
  const baseIds = new Set(bases.map((b) => b.id));
  const trucks = (allTrucks ?? []).filter((t) => profile.all_bases || (t.base_id && baseIds.has(t.base_id)));
  const truckIds = new Set(trucks.map((t) => t.id as string));
  const gpsTrucks = trucks.filter((t) => !!t.wialon_unit_id);
  const positionByTruck = new Map((positions ?? []).filter((p) => truckIds.has(p.truck_id)).map((p) => [p.truck_id as string, p]));
  const now = Date.now();
  const lastMoveByTruck = new Map<string, string>();
  for (const row of daily ?? []) {
    if (!row.last_move) continue;
    const previous = lastMoveByTruck.get(row.truck_id as string);
    if (!previous || Date.parse(row.last_move) > Date.parse(previous)) lastMoveByTruck.set(row.truck_id as string, row.last_move as string);
  }
  const gpsRows = gpsTrucks.map((t) => {
    const p = positionByTruck.get(t.id as string);
    const age = p?.at ? Math.max(0, (now - Date.parse(p.at)) / 3600000) : null;
    const lastMoveAt = lastMoveByTruck.get(t.id as string) ?? null;
    const movementAge = lastMoveAt ? Math.max(0, (now - Date.parse(lastMoveAt)) / 3600000) : null;
    return { truck: t, position: p, age, lastMoveAt, movementAge };
  });
  const stale = gpsRows.filter((r) => r.age == null || r.age > 6).sort((a, b) => (b.age ?? 1e9) - (a.age ?? 1e9));
  const inactive28 = gpsRows.filter((r) => r.movementAge != null && r.movementAge >= 28).sort((a, b) => (b.movementAge ?? 0) - (a.movementAge ?? 0));

  const rawWaiting = await waitingRows(supabase, { from: addDays(today, -1), to: today, onlyOver: true });
  const waiting = rawWaiting.filter((v) => profile.all_bases || (!!v.base_id && baseIds.has(v.base_id)));
  const syncText = sync
    ? sync.ok ? `Last GPS data sync: ${formatDateTime(sync.at)}` : `Last GPS sync failed: ${(sync.detail as { error?: string } | null)?.error ?? "check sync log"}`
    : "GPS sync status unavailable";

  return (
    <>
      <AppHeader profile={profile} />
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-5 pb-24">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-brand-700">Operations · Tracking</p>
            <h1 className="mt-1 text-2xl font-bold">Tracking Control Tower</h1>
            <p className="mt-1 text-sm text-slate-600">Fleet visibility and operational exceptions · {today}</p>
          </div>
          <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700">{syncText}</span>
        </div>

        <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Metric label="Fleet with GPS" value={gpsTrucks.length} note={`of ${trucks.length} active trucks in your base scope`} />
          <Metric label="GPS stale over 6h" value={stale.length} note="Includes trucks with no recorded position" alert />
          <Metric label="Inactive over 28h" value={inactive28.length} note="Based on last recorded movement, not position age" alert />
          <Metric label="Customer delays" value={waiting.length} note="Visits exceeding configured free hours" alert />
        </div>

        <section className="card mt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-bold">Priority exceptions</h2>
              <p className="text-xs text-slate-500">Items requiring tracker verification. GPS evidence is not proof of delivery.</p>
            </div>
            <span className="text-xs text-slate-500">{stale.length + inactive28.length + waiting.length} signals</span>
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <div className="rounded-lg border border-slate-200 p-3">
              <p className="font-semibold">Inactive trucks · 28h+</p>
              {inactive28.length ? <ul className="mt-2 space-y-1 text-sm">{inactive28.slice(0, 8).map((r) => <li key={r.truck.id}><span className="font-semibold">{r.truck.plate}</span> · {hoursText(r.movementAge ?? 0)} since last movement</li>)}</ul> : <p className="mt-2 text-sm text-slate-500">No trucks currently meet this threshold.</p>}
            </div>
            <div className="rounded-lg border border-slate-200 p-3">
              <p className="font-semibold">Customer waiting time exceeded</p>
              {waiting.length ? <ul className="mt-2 space-y-1 text-sm">{waiting.slice(0, 8).map((v) => <li key={v.id}><span className="font-semibold">{v.plate}</span> · {v.client ?? siteName(v.site)} · {hoursText(v.over)} over free time{v.ongoing ? " · still there" : ""}</li>)}</ul> : <p className="mt-2 text-sm text-slate-500">No recorded visits exceed free time in this period.</p>}
            </div>
          </div>
        </section>

        <section className="card mt-5">
          <h2 className="font-bold">Fleet GPS status</h2>
          <p className="text-xs text-slate-500">Position freshness is measured from the latest Wialon timestamp, not the time this page was opened.</p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full">
              <thead><tr><th className={th}>Truck</th><th className={th}>Last known location</th><th className={th}>Last update</th><th className={th}>Status</th></tr></thead>
              <tbody>
                {gpsRows.sort((a,b)=>(a.age ?? -1)-(b.age ?? -1)).map((r) => (
                  <tr key={r.truck.id} className="border-t border-slate-100">
                    <td className={td}><span className="font-semibold">{r.truck.plate}</span><span className="block text-xs text-slate-500">{(allBases ?? []).find((b) => b.id === r.truck.base_id)?.name ?? "No base"}</span></td>
                    <td className={td}>{r.position?.place ?? (r.position?.lat != null && r.position?.lon != null ? <a className="text-brand-700 underline" href={mapLink(r.position.lat,r.position.lon)} target="_blank" rel="noreferrer">View coordinates</a> : "No position recorded")}{r.position?.lat != null && r.position?.lon != null && r.position.place && <a className="ml-2 text-xs text-brand-700 underline" href={mapLink(r.position.lat,r.position.lon)} target="_blank" rel="noreferrer">Map</a>}</td>
                    <td className={td}>{r.position?.at ? formatDateTime(r.position.at) : "Never"}{r.lastMoveAt && <span className="block text-xs text-slate-500">Last movement: {formatDateTime(r.lastMoveAt)}</span>}</td>
                    <td className={td}>{r.age == null ? <span className="font-semibold text-red-700">No GPS fix</span> : r.movementAge != null && r.movementAge >= 28 ? <span className="font-semibold text-red-700">No movement 28h+</span> : r.age > 6 ? <span className="font-semibold text-amber-700">Stale {hoursText(r.age)}</span> : <span className="font-semibold text-green-700">Recent · {hoursText(r.age)}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!gpsRows.length && <p className="py-4 text-sm text-slate-500">No active GPS-equipped trucks are assigned to this user's base scope.</p>}
          </div>
        </section>

        <section className="card mt-5">
          <h2 className="font-bold">Customer delays</h2>
          <p className="text-xs text-slate-500">Visits from today and yesterday that exceeded the configured free hours. Confirm the cause with the driver or Operations before classifying it as customer-caused.</p>
          {waiting.length ? <div className="mt-3 overflow-x-auto"><table className="w-full"><thead><tr><th className={th}>Truck</th><th className={th}>Customer / site</th><th className={th}>Arrival</th><th className={th}>Time over</th></tr></thead><tbody>{waiting.map((v) => <tr key={v.id} className="border-t border-slate-100"><td className={td}>{v.plate}</td><td className={td}>{v.client ?? siteName(v.site)}</td><td className={td}>{formatDateTime(v.arrived_at)}{v.ongoing ? " · ongoing" : ""}</td><td className={td}>{hoursText(v.over)}</td></tr>)}</tbody></table></div> : <p className="mt-2 text-sm text-slate-500">No customer delay exceptions found.</p>}
        </section>

        <section className="card mt-5">
          <h2 className="font-bold">Existing operational controls</h2>
          <p className="text-xs text-slate-500">These existing screens remain the source for their respective checks.</p>
          <div className="mt-3 flex flex-wrap gap-3 text-sm">
            {can(profile, "dashboard", "users") && <Link href="/control" className="font-semibold text-brand-700 underline">GPS Control</Link>}
            {can(profile, "dashboard", "users") && <Link href="/gaps" className="font-semibold text-brand-700 underline">Geofence gaps</Link>}
            {can(profile, "job_control") && <Link href="/jobs" className="font-semibold text-brand-700 underline">Ethos Job Control</Link>}
          </div>
        </section>

        <p className="mt-4 text-xs text-slate-500">Read-only workspace. A GPS arrival is not delivery confirmation. Exception follow-up and closure must be recorded only after the incident workflow and audit log are implemented.</p>
      </main>
    </>
  );
}
