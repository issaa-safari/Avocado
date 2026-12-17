import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { AppHeader } from "@/components/app-header";
import { GapsMap, type MapGap, type MapZone } from "@/components/gaps-map";
import { requirePerm } from "@/lib/auth";
import { GAPS, knownSiteIds, suggestionText, type Gap } from "@/lib/geofence-gaps";
import { gapsData } from "@/lib/geofence-gaps-data";
import { hoursText, mapLink, shortTime } from "@/lib/gps";
import { JOB_CONTROL } from "@/lib/job-control-settings";
import { myBases } from "@/lib/permissions";
import { createClient } from "@/lib/supabase/server";
import { ignoreGap, unignoreGap } from "./actions";

export const metadata: Metadata = { title: "Geofence gaps" };

const BADGE = {
  new: { text: "New", cls: "bg-red-100 text-red-800" },
  bigger: { text: "Bigger", cls: "bg-orange-100 text-orange-800" },
  type: { text: "Site type", cls: "bg-yellow-100 text-yellow-900" },
} as const;

const directions = (g: { lat: number; lon: number }) => `https://www.google.com/maps/dir/?api=1&destination=${g.lat},${g.lon}`;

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
      {count > 0 && <div className="mt-2">{children}</div>}
    </section>
  );
}

function Hidden({ days, base }: { days: number; base: string | null }) {
  return (
    <>
      <input type="hidden" name="days" value={days} />
      {base && <input type="hidden" name="base" value={base} />}
    </>
  );
}

function GapRow({ g, n, days, base }: { g: Gap; n: number; days: number; base: string | null }) {
  const b = BADGE[g.suggestion.kind];
  return (
    <li className="border-t border-slate-100 py-3 first:border-t-0" data-testid="gap">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand-700 text-sm font-bold text-white">{n}</span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold">
            <span className={`mr-2 rounded-full px-2 py-0.5 text-xs ${b.cls}`}>{b.text}</span>
            {g.place ?? "No address"}
          </p>
          <p className="mt-0.5 text-sm">{suggestionText(g.suggestion)}</p>
          <p className="mt-0.5 text-xs text-slate-600">
            {g.trucks.length} truck{g.trucks.length === 1 ? "" : "s"} · {g.stops} stop{g.stops === 1 ? "" : "s"} · {hoursText(g.hours)} in all · longest{" "}
            {hoursText(g.longestHours)} · {g.days} day{g.days === 1 ? "" : "s"} · last {shortTime(g.last)}
          </p>
          {g.now.length > 0 && <p className="mt-0.5 text-xs font-semibold text-red-700">There now: {g.now.join(", ")}</p>}
          <p className="mt-0.5 text-xs text-slate-500">
            {g.trucks.join(", ")}
            {g.nearest ? (g.nearest.metres > 0 ? ` · ${g.nearest.metres} m from ${g.nearest.name}` : ` · inside ${g.nearest.name}`) : ""}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <a href={directions(g)} target="_blank" rel="noreferrer" className="btn-primary min-h-9 px-3 py-1 text-sm">
              Directions
            </a>
            <a href={mapLink(g.lat, g.lon)} target="_blank" rel="noreferrer" className="text-sm text-brand-700 underline">
              {g.lat}, {g.lon}
            </a>
          </div>
          <details className="mt-2 text-sm">
            <summary className="cursor-pointer text-slate-500">Ignore this place…</summary>
            <form action={ignoreGap} className="mt-2 flex flex-wrap items-end gap-2">
              <Hidden days={days} base={base} />
              <input type="hidden" name="lat" value={g.lat} />
              <input type="hidden" name="lon" value={g.lon} />
              <input type="hidden" name="radius" value={Math.max(GAPS.groupMetres, g.spread + 100)} />
              <div className="min-w-48 flex-1">
                <label className="label" htmlFor={`why-${g.key}`}>
                  Why
                </label>
                <input id={`why-${g.key}`} name="reason" className="input py-2" required minLength={2} maxLength={200} placeholder="e.g. driver's home, fuel station" />
              </div>
              <button className="btn-secondary min-h-10 py-2">Ignore</button>
            </form>
          </details>
        </div>
      </div>
    </li>
  );
}

/** Where trucks stop outside known sites, worst first, with what to do about each place. */
export default async function GapsPage({ searchParams }: PageProps<"/gaps">) {
  const profile = await requirePerm("dashboard", "users");
  const sp = await searchParams;
  const supabase = await createClient();
  const days = GAPS.dayChoices.includes(Number(sp.days)) ? Number(sp.days) : GAPS.defaultDays;

  const { data: allBases } = await supabase.from("bases").select("id, name").eq("active", true).order("sort_order");
  const bases = myBases(profile, allBases ?? []);
  const base = bases.find((b) => b.id === sp.base)?.id ?? (profile.all_bases ? null : (bases[0]?.id ?? null));
  const d = await gapsData(supabase, { days, base });

  const known = knownSiteIds(d.geofences);
  const zones: MapZone[] = d.geofences
    .filter((z) => z.shape && z.lat != null && z.lon != null && !(z.locked && z.type === "other"))
    .map((z) => ({ name: z.name, known: known.has(z.wialon_id), shape: z.shape!, lat: z.lat!, lon: z.lon!, radius_m: z.radius_m, points: z.points }));
  const pins: MapGap[] = d.gaps.map((g, i) => ({ n: i + 1, lat: g.lat, lon: g.lon, label: g.place ?? suggestionText(g.suggestion), kind: g.suggestion.kind }));
  const counts = { new: 0, bigger: 0, type: 0 };
  for (const g of d.gaps) counts[g.suggestion.kind]++;

  return (
    <>
      <AppHeader profile={profile} />
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 pt-4 pb-24">
        <div className="flex items-center justify-between gap-2">
          <h1 className="text-xl font-bold">Geofence gaps</h1>
          <Link href="/control" className="text-sm font-semibold text-brand-700 underline">
            Control
          </Link>
        </div>
        <p className="mt-1 text-sm text-slate-600">
          Places where trucks stopped {JOB_CONTROL.stopMinutes} min or more outside known sites (customer, loading, yard, border). Job control counts each of these
          stops as a job start. Worst first, by truck-hours.
        </p>

        <form className="mt-3 flex flex-wrap items-end gap-3" action="/gaps">
          <div className="min-w-28 flex-1">
            <label className="label" htmlFor="gap-days">
              Last
            </label>
            <select id="gap-days" name="days" className="input py-2" defaultValue={days}>
              {GAPS.dayChoices.map((n) => (
                <option key={n} value={n}>
                  {n} days
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-32 flex-1">
            <label className="label" htmlFor="gap-base">
              Trucks of
            </label>
            <select id="gap-base" name="base" className="input py-2" defaultValue={base ?? ""}>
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

        {typeof sp.ok === "string" && <p className="mt-3 rounded-lg bg-green-50 px-3 py-2 text-sm text-green-800">{sp.ok}</p>}
        {typeof sp.error === "string" && (
          <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
            {sp.error}
          </p>
        )}
        {!d.shapes && (
          <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
            Geofence shapes haven&apos;t come from Wialon yet, so distances to the nearest geofence and the map show after the next GPS update.
          </p>
        )}

        <nav className="mt-3 flex flex-wrap gap-2 text-sm" aria-label="Summary">
          <span className={`rounded-full px-3 py-1 font-semibold ${BADGE.new.cls}`}>New {counts.new}</span>
          <span className={`rounded-full px-3 py-1 font-semibold ${BADGE.bigger.cls}`}>Bigger {counts.bigger}</span>
          {counts.type > 0 && <span className={`rounded-full px-3 py-1 font-semibold ${BADGE.type.cls}`}>Site type {counts.type}</span>}
          {d.duplicates.length > 0 && <a href="#duplicates" className="rounded-full bg-slate-100 px-3 py-1 font-semibold text-slate-700">Duplicates {d.duplicates.length}</a>}
          {d.ignored.length > 0 && <a href="#ignored" className="rounded-full bg-slate-100 px-3 py-1 font-semibold text-slate-700">Ignored {d.ignored.length}</a>}
        </nav>

        {d.shapes && (zones.length > 0 || pins.length > 0) && <GapsMap zones={zones} gaps={pins} />}

        <Section title="Places to fix" help={`Stops in the last ${days} days, grouped when within ${GAPS.groupMetres} m of each other. A place drops off once a geofence covers it.`} count={d.gaps.length}>
          <ol>
            {d.gaps.map((g, i) => (
              <GapRow key={g.key} g={g} n={i + 1} days={days} base={base} />
            ))}
          </ol>
        </Section>

        {d.duplicates.length > 0 && (
          <div id="duplicates">
            <Section title="Duplicate geofences" help="A geofence lying wholly inside another: delete one in Wialon (usually the smaller)." count={d.duplicates.length}>
              <ul className="space-y-1 text-sm">
                {d.duplicates.map((x) => (
                  <li key={`${x.inner}|${x.outer}`}>
                    <strong>{x.inner}</strong> is inside <strong>{x.outer}</strong>
                  </li>
                ))}
              </ul>
            </Section>
          </div>
        )}

        {d.gone.length > 0 && (
          <Section title="Not in Wialon any more" help="The app still has these geofences, but Wialon no longer sends them. Check whether they were deleted on purpose." count={d.gone.length}>
            <ul className="list-disc pl-5 text-sm">
              {d.gone.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          </Section>
        )}

        {d.ignored.length > 0 && (
          <div id="ignored">
            <Section title="Ignored" help="Places marked ignore. They stay here so they can be brought back." count={d.ignored.length}>
              <ul className="text-sm">
                {d.ignored.map((g) => (
                  <li key={g.key} className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 py-2 first:border-t-0">
                    <span>
                      <a href={mapLink(g.lat, g.lon)} target="_blank" rel="noreferrer" className="font-semibold underline">
                        {g.place ?? `${g.lat}, ${g.lon}`}
                      </a>
                      <span className="block text-xs text-slate-500">
                        {g.ignored!.reason} · {g.ignored!.by ?? "?"} · {shortTime(g.ignored!.created_at)} · {hoursText(g.hours)} of stops since
                      </span>
                    </span>
                    <form action={unignoreGap}>
                      <Hidden days={days} base={base} />
                      <input type="hidden" name="id" value={g.ignored!.id} />
                      <button className="btn-secondary min-h-9 py-1 text-sm">Bring back</button>
                    </form>
                  </li>
                ))}
              </ul>
            </Section>
          </div>
        )}
      </main>
    </>
  );
}
