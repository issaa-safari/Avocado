import type { Metadata } from "next";
import Link from "next/link";
import { AppHeader } from "@/components/app-header";
import { GapsMap, type MapZone } from "@/components/gaps-map";
import { requirePerm } from "@/lib/auth";
import { addDays, formatDate, todayISO } from "@/lib/dates";
import { hoursText, siteName } from "@/lib/gps";
import { NEEDS_DECISION, VISIT_STATUS, isVisitStatus, siteChecks, type CheckItem, type Geofence } from "@/lib/sites";
import { createClient } from "@/lib/supabase/server";
import { ActionForm } from "./action-form";
import {
  addClientSite,
  decideVisit,
  linkPlace,
  removeClientSite,
  setArea,
  setClientFreeHours,
  unlinkPlace,
  updateClientSite,
} from "./actions";

export const metadata: Metadata = { title: "Sites and clients" };

const TABS = [
  ["client", "Client setup"],
  ["sites", "All sites"],
  ["checks", "Checks"],
  ["sort", "Visits to sort"],
] as const;
type Tab = (typeof TABS)[number][0];
const TYPE_LABEL: Record<string, string> = { customer: "customer", loading: "loading", yard: "yard / port", border: "border", other: "other" };
const CHECK_LABEL: Record<CheckItem["kind"], string> = {
  overlap: "Overlapping sites",
  duplicate: "Duplicates",
  unnamed: "Unnamed",
  wrong_type: "Site type to confirm",
  no_shape: "No shape from Wialon",
};

type Link_ = { id: string; client_id: string; wialon_geofence_id: number; role: "site" | "queue"; free_hours: number | null };
type PlaceLink = { id: string; place_id: string; wialon_geofence_id: number };

/**
 * One setup screen for sites: a client's sites (gate / yard or queue, own free hours), its places and
 * its free hours, on a map; every site with its Area label; the check lists; and visits to sort out.
 * Geofence shapes are still drawn in Wialon.
 */
export default async function SitesPage({ searchParams }: PageProps<"/admin/master/sites">) {
  const profile = await requirePerm("master_data");
  const sp = await searchParams;
  const tab: Tab = TABS.some(([k]) => k === sp.tab) ? (sp.tab as Tab) : "client";
  const supabase = await createClient();
  const today = todayISO();

  const [geoQ, linkQ, clientQ, placeQ, placeLinkQ, settingQ] = await Promise.all([
    supabase.from("gps_geofences").select("wialon_id, name, site_type, shape, lat, lon, radius_m, points").order("name"),
    supabase.from("client_geofences").select("id, client_id, wialon_geofence_id, role, free_hours"),
    supabase.from("clients").select("id, name, free_hours").eq("active", true).is("merged_into_id", null).order("name"),
    supabase.from("places").select("id, name").eq("active", true).is("merged_into_id", null).order("name"),
    supabase.from("place_geofences").select("id, place_id, wialon_geofence_id"),
    supabase.from("site_settings").select("wialon_geofence_id, area"),
  ]);
  const geofences = (geoQ.data ?? []).map((g) => ({ ...g, wialon_id: Number(g.wialon_id) })) as Geofence[];
  const geoBy = new Map(geofences.map((g) => [g.wialon_id, g]));
  const links = (linkQ.data ?? []).map((l) => ({ ...l, wialon_geofence_id: Number(l.wialon_geofence_id), free_hours: l.free_hours == null ? null : Number(l.free_hours) })) as Link_[];
  const clients = (clientQ.data ?? []).map((c) => ({ id: c.id as string, name: c.name as string, free_hours: Number(c.free_hours) }));
  const clientBy = new Map(clients.map((c) => [c.id, c]));
  const places = (placeQ.data ?? []).map((p) => ({ id: p.id as string, name: p.name as string }));
  const placeBy = new Map(places.map((p) => [p.id, p]));
  const placeLinks = (placeLinkQ.data ?? []).map((l) => ({ ...l, wialon_geofence_id: Number(l.wialon_geofence_id) })) as PlaceLink[];
  const area = new Map((settingQ.data ?? []).map((s) => [Number(s.wialon_geofence_id), s.area as string]));
  const gName = (id: number) => (geoBy.get(id) ? siteName(geoBy.get(id)!.name) : `#${id}`);
  const siteOptions = [...geofences].sort((a, b) => Number(b.site_type === "customer") - Number(a.site_type === "customer") || a.name.localeCompare(b.name));
  const linkedSites = new Set(links.map((l) => l.wialon_geofence_id));

  return (
    <>
      <AppHeader profile={profile} wide />
      <main className="mx-auto w-full max-w-4xl flex-1 px-3 py-5 sm:px-4">
        <p className="text-sm">
          <Link href="/admin/master?list=client" className="text-brand-700 underline">
            ← Master data
          </Link>
        </p>
        <h1 className="mt-1 text-xl font-bold">Sites and clients</h1>
        <p className="text-sm text-slate-600">
          A geofence says where a truck stopped; the job file says for whom. A site can have several clients and a client several sites.
          Shapes are drawn in Wialon; new geofences appear after the next GPS update.
        </p>
        <nav aria-label="Lists" className="mt-3 flex flex-wrap gap-2">
          {TABS.map(([k, label]) => (
            <Link
              key={k}
              href={`/admin/master/sites?tab=${k}`}
              aria-current={k === tab ? "page" : undefined}
              className={`rounded-lg px-3 py-2 text-sm font-semibold ${k === tab ? "bg-brand-700 text-white" : "border border-slate-300 bg-white text-slate-700"}`}
            >
              {label}
            </Link>
          ))}
        </nav>

        {tab === "client" && (
          <ClientSetup
            clientId={typeof sp.client === "string" ? sp.client : ""}
            {...{ clients, clientBy, links, geofences, geoBy, siteOptions, places, placeBy, placeLinks, gName }}
          />
        )}

        {tab === "sites" && (
          <section className="mt-4" aria-label="All sites">
            <p className="text-sm text-slate-600">
              {linkedSites.size} of {geofences.filter((g) => g.site_type === "customer").length} customer sites have a client. The Area label is for lists
              and reports only; arrival and waiting time always use the exact site.
            </p>
            <ul className="mt-2 space-y-2">
              {siteOptions.map((g) => {
                const cs = links.filter((l) => l.wialon_geofence_id === g.wialon_id);
                const ps = placeLinks.filter((l) => l.wialon_geofence_id === g.wialon_id);
                return (
                  <li key={g.wialon_id} className="card" data-testid="site-row">
                    <p className="font-semibold break-words">
                      {g.name} <span className="text-xs font-normal text-slate-500">· {TYPE_LABEL[g.site_type] ?? g.site_type}</span>
                    </p>
                    <p className="text-sm text-slate-700">
                      Clients:{" "}
                      {cs.length
                        ? cs.map((l, i) => (
                            <span key={l.id}>
                              {i > 0 && ", "}
                              <Link className="text-brand-700 underline" href={`/admin/master/sites?tab=client&client=${l.client_id}`}>
                                {clientBy.get(l.client_id)?.name ?? "?"}
                              </Link>
                              {l.role === "queue" && " (queue)"}
                            </span>
                          ))
                        : <span className="text-amber-800">none</span>}
                      {" · "}Places: {ps.length ? ps.map((l) => placeBy.get(l.place_id)?.name ?? "?").join(", ") : "none"}
                    </p>
                    <ActionForm action={setArea} submit="Save" plain className="mt-1 flex flex-wrap items-end gap-2">
                      <input type="hidden" name="geofence" value={g.wialon_id} />
                      <div className="min-w-40 flex-1">
                        <label className="label" htmlFor={`area-${g.wialon_id}`}>
                          Area (optional)
                        </label>
                        <input id={`area-${g.wialon_id}`} name="area" className="input py-2" defaultValue={area.get(g.wialon_id) ?? ""} placeholder="e.g. Athi River" />
                      </div>
                    </ActionForm>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {tab === "checks" && <Checks geofences={geofences} supabase={supabase} />}

        {tab === "sort" && <ToSort {...{ supabase, today, clients, clientBy, links, gName }} />}
      </main>
    </>
  );
}

type Supabase = Awaited<ReturnType<typeof createClient>>;

function ClientSetup(p: {
  clientId: string;
  clients: { id: string; name: string; free_hours: number }[];
  clientBy: Map<string, { id: string; name: string; free_hours: number }>;
  links: Link_[];
  geofences: Geofence[];
  geoBy: Map<number, Geofence>;
  siteOptions: Geofence[];
  places: { id: string; name: string }[];
  placeBy: Map<string, { id: string; name: string }>;
  placeLinks: PlaceLink[];
  gName: (id: number) => string;
}) {
  const client = p.clientBy.get(p.clientId);
  const mine = client ? p.links.filter((l) => l.client_id === client.id) : [];
  const mineIds = new Set(mine.map((l) => l.wialon_geofence_id));
  const myPlaces = p.placeLinks.filter((l) => mineIds.has(l.wialon_geofence_id));
  const zone = (g: Geofence, known: boolean): MapZone | null =>
    g.shape && g.lat != null && g.lon != null ? { name: g.name, known, shape: g.shape, lat: g.lat, lon: g.lon, radius_m: g.radius_m, points: g.points } : null;
  const zones = p.geofences.map((g) => zone(g, mineIds.has(g.wialon_id))).filter((z): z is MapZone => !!z);
  const counts = new Map<string, number>();
  for (const l of p.links) counts.set(l.client_id, (counts.get(l.client_id) ?? 0) + 1);

  return (
    <section className="mt-4" aria-label="Client setup">
      <form action="/admin/master/sites" className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="tab" value="client" />
        <div className="min-w-56 flex-1">
          <label className="label" htmlFor="pick-client">
            Client
          </label>
          <select id="pick-client" name="client" className="input py-2" defaultValue={client?.id ?? ""}>
            <option value="">Choose a client…</option>
            {p.clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({counts.get(c.id) ?? 0} sites)
              </option>
            ))}
          </select>
        </div>
        <button className="btn-secondary min-h-10 py-2">Show</button>
      </form>

      {!client && <p className="mt-3 text-sm text-slate-600">Choose a client to see its sites, places and free hours.</p>}

      {client && (
        <>
          <div className="card mt-3">
            <h2 className="font-bold">{client.name}: free hours</h2>
            <ActionForm action={setClientFreeHours} submit="Save" testId="client-free-hours">
              <input type="hidden" name="client" value={client.id} />
              <div className="w-32">
                <label className="label" htmlFor="free-hours">
                  Free hours per visit
                </label>
                <input id="free-hours" name="free_hours" inputMode="decimal" className="input py-2" defaultValue={client.free_hours} />
              </div>
            </ActionForm>
            <p className="mt-1 text-xs text-slate-500">A site below can have its own free hours; empty uses this one.</p>
          </div>

          <div className="card mt-3" data-testid="client-sites">
            <h2 className="font-bold">Sites ({mine.length})</h2>
            {zones.length > 0 && (
              <GapsMap zones={zones} gaps={[]} testId="sites-map" legend="Blue: this client's sites · grey dashed: other geofences. Shapes come from Wialon." />
            )}
            <ul className="mt-2">
              {mine.map((l) => (
                <li key={l.id} className="border-t border-slate-100 py-2">
                  <p className="text-sm font-semibold break-words">
                    {p.geoBy.get(l.wialon_geofence_id)?.name ?? `#${l.wialon_geofence_id}`}{" "}
                    <span className="font-normal text-slate-500">· {TYPE_LABEL[p.geoBy.get(l.wialon_geofence_id)?.site_type ?? ""] ?? "?"}</span>
                  </p>
                  <div className="flex flex-wrap items-end gap-2">
                    <ActionForm action={updateClientSite} submit="Save" plain>
                      <input type="hidden" name="id" value={l.id} />
                      <div>
                        <label className="label" htmlFor={`role-${l.id}`}>
                          What it is
                        </label>
                        <select id={`role-${l.id}`} name="role" className="input py-2" defaultValue={l.role}>
                          <option value="site">Gate / yard</option>
                          <option value="queue">Queue outside the gate</option>
                        </select>
                      </div>
                      <div className="w-28">
                        <label className="label" htmlFor={`free-${l.id}`}>
                          Free hours
                        </label>
                        <input id={`free-${l.id}`} name="free_hours" inputMode="decimal" className="input py-2" defaultValue={l.free_hours ?? ""} placeholder={String(client.free_hours)} />
                      </div>
                    </ActionForm>
                    <ActionForm action={removeClientSite} submit="Remove" plain>
                      <input type="hidden" name="id" value={l.id} />
                    </ActionForm>
                  </div>
                </li>
              ))}
              {!mine.length && <li className="text-sm text-slate-600">No sites yet.</li>}
            </ul>
            <ActionForm action={addClientSite} submit="Add site" className="mt-2 flex flex-wrap items-end gap-2 border-t border-slate-200 pt-2" testId="add-client-site">
              <input type="hidden" name="client" value={client.id} />
              <div className="min-w-56 flex-1">
                <label className="label" htmlFor="add-site">
                  Add a site
                </label>
                <select id="add-site" name="geofence" className="input py-2" defaultValue="">
                  <option value="">Choose…</option>
                  {p.siteOptions
                    .filter((g) => !mineIds.has(g.wialon_id))
                    .map((g) => (
                      <option key={g.wialon_id} value={g.wialon_id}>
                        {g.name} · {TYPE_LABEL[g.site_type] ?? g.site_type}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="label" htmlFor="add-role">
                  What it is
                </label>
                <select id="add-role" name="role" className="input py-2" defaultValue="site">
                  <option value="site">Gate / yard</option>
                  <option value="queue">Queue outside the gate</option>
                </select>
              </div>
            </ActionForm>
          </div>

          <div className="card mt-3" data-testid="client-places">
            <h2 className="font-bold">Places (From / To)</h2>
            <p className="text-xs text-slate-500">The From / To places that mean one of these sites. One place can have several sites.</p>
            <ul className="mt-1">
              {myPlaces.map((l) => (
                <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 py-1 text-sm">
                  <span>
                    <span className="font-semibold">{p.placeBy.get(l.place_id)?.name ?? "?"}</span> → {p.gName(l.wialon_geofence_id)}
                  </span>
                  <ActionForm action={unlinkPlace} submit="Unlink" plain>
                    <input type="hidden" name="id" value={l.id} />
                  </ActionForm>
                </li>
              ))}
              {!myPlaces.length && <li className="text-sm text-slate-600">No place linked to these sites yet.</li>}
            </ul>
            {mine.length > 0 && (
              <ActionForm action={linkPlace} submit="Link place" className="mt-2 flex flex-wrap items-end gap-2 border-t border-slate-200 pt-2">
                <div className="min-w-44 flex-1">
                  <label className="label" htmlFor="link-place">
                    Place
                  </label>
                  <select id="link-place" name="place" className="input py-2" defaultValue="">
                    <option value="">Choose…</option>
                    {p.places.map((pl) => (
                      <option key={pl.id} value={pl.id}>
                        {pl.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="min-w-44 flex-1">
                  <label className="label" htmlFor="link-place-site">
                    Site
                  </label>
                  <select id="link-place-site" name="geofence" className="input py-2" defaultValue="">
                    <option value="">Choose…</option>
                    {mine.map((l) => (
                      <option key={l.id} value={l.wialon_geofence_id}>
                        {p.gName(l.wialon_geofence_id)}
                      </option>
                    ))}
                  </select>
                </div>
              </ActionForm>
            )}
          </div>
        </>
      )}
    </section>
  );
}

async function Checks({ geofences, supabase }: { geofences: Geofence[]; supabase: Supabase }) {
  const { data, error } = await supabase.rpc("site_overlaps", { p_days: 60 });
  const co = (data ?? []).map((r: { geofence_a: number; geofence_b: number; visits: number; last_seen: string }) => ({
    geofence_a: Number(r.geofence_a), geofence_b: Number(r.geofence_b), visits: Number(r.visits), last_seen: r.last_seen,
  }));
  const items = siteChecks(geofences, co);
  return (
    <section className="mt-4 space-y-3" aria-label="Checks">
      <p className="text-sm text-slate-600">
        Fix these in Wialon. When a truck is inside two sites for the same time, the smaller site counts; a short stop inside a longer visit counts as part of the longer visit. Hours are never counted twice. Nothing here is changed for you;
        site types named CUST but marked otherwise wait for your answer.
      </p>
      {error && <p className="text-sm text-red-700">{error.message}</p>}
      {(Object.keys(CHECK_LABEL) as CheckItem["kind"][]).map((k) => {
        const list = items.filter((i) => i.kind === k);
        return (
          <div key={k} className="card" data-testid={`check-${k}`}>
            <h2 className="font-bold">
              {CHECK_LABEL[k]} <span className="text-sm font-normal text-slate-500">({list.length})</span>
            </h2>
            <ul className="mt-1 text-sm">
              {list.map((i) => (
                <li key={`${k}-${i.ids.join("-")}`} className="border-t border-slate-100 py-1">
                  <span className="font-semibold break-words">{i.text}</span>
                  <span className="block text-xs text-slate-600">{i.detail}</span>
                </li>
              ))}
              {!list.length && <li className="text-slate-500">None.</li>}
            </ul>
          </div>
        );
      })}
    </section>
  );
}

type SortRow = {
  truck_id: string;
  plate: string;
  geofence_id: number;
  geofence_name: string;
  arrived_date: string;
  hours: number;
  status: string;
  job_clients: string[] | null;
  job_files: string[] | null;
  client_name: string | null;
};

async function ToSort(p: {
  supabase: Supabase;
  today: string;
  clients: { id: string; name: string }[];
  clientBy: Map<string, { id: string; name: string }>;
  links: Link_[];
  gName: (id: number) => string;
}) {
  const from = addDays(p.today, -30);
  const { data, error } = await p.supabase
    .from("client_site_visits")
    .select("truck_id, plate, geofence_id, geofence_name, arrived_date, hours, status, job_clients, job_files, client_name")
    .eq("site_type", "customer")
    .gte("arrived_date", from)
    .in("status", [...NEEDS_DECISION, "confirmed", "marked_wrong", "not_linked"])
    .order("arrived_date", { ascending: false })
    .limit(2000);
  const rows = (data ?? []) as SortRow[];
  // one decision per truck, site and day
  const groups = new Map<string, SortRow & { visits: number }>();
  for (const r of rows) {
    const k = `${r.truck_id}|${r.geofence_id}|${r.arrived_date}`;
    const g = groups.get(k);
    if (g) {
      g.visits += 1;
      g.hours += Number(r.hours);
    } else groups.set(k, { ...r, geofence_id: Number(r.geofence_id), hours: Number(r.hours), visits: 1 });
  }
  const list = [...groups.values()];
  const open = list.filter((r) => NEEDS_DECISION.includes(r.status as never));
  const decided = list.filter((r) => r.status === "confirmed" || r.status === "marked_wrong");
  const notLinked = new Map<number, { name: string; visits: number; hours: number }>();
  for (const r of list.filter((x) => x.status === "not_linked")) {
    const n = notLinked.get(r.geofence_id) ?? { name: r.geofence_name, visits: 0, hours: 0 };
    n.visits += r.visits;
    n.hours += r.hours;
    notLinked.set(r.geofence_id, n);
  }
  const siteClients = (g: number) => p.links.filter((l) => l.wialon_geofence_id === g).map((l) => l.client_id);

  return (
    <section className="mt-4 space-y-3" aria-label="Visits to sort">
      <p className="text-sm text-slate-600">
        Last 30 days, from {formatDate(from)}. These visits are not charged to anyone until you decide. One decision covers the truck&apos;s visits
        to that site on that day.
      </p>
      {error && <p className="text-sm text-red-700">{error.message}</p>}
      <div className="card" data-testid="sort-open">
        <h2 className="font-bold">To decide ({open.length})</h2>
        <ul>
          {open.map((r) => {
            const sc = siteClients(r.geofence_id);
            const jc = (r.job_clients ?? []).filter((c) => p.clientBy.has(c));
            const status = isVisitStatus(r.status) ? VISIT_STATUS[r.status] : null;
            const choices = [...new Set([...sc, ...jc])].map((id) => p.clientBy.get(id)).filter((c): c is { id: string; name: string } => !!c);
            const key = `${r.truck_id}-${r.geofence_id}-${r.arrived_date}`;
            const hidden = (
              <>
                <input type="hidden" name="truck" value={r.truck_id} />
                <input type="hidden" name="geofence" value={r.geofence_id} />
                <input type="hidden" name="date" value={r.arrived_date} />
              </>
            );
            return (
              <li key={key} className="border-t border-slate-100 py-2">
                <p className="text-sm">
                  <span className="font-semibold">{r.plate}</span> at {siteName(r.geofence_name)} · {formatDate(r.arrived_date)} · {hoursText(r.hours)}
                  {r.visits > 1 && ` (${r.visits} visits)`}
                </p>
                <p className="text-xs text-amber-800">
                  {status?.label}: {status?.help}
                </p>
                <p className="text-xs text-slate-600">
                  Site&apos;s clients: {sc.map((c) => p.clientBy.get(c)?.name ?? "?").join(", ") || "none"} · Truck&apos;s job:{" "}
                  {jc.map((c) => p.clientBy.get(c)!.name).join(", ") || "none"}
                  {r.job_files?.length ? ` (${r.job_files.join(", ")})` : ""}
                </p>
                <div className="mt-1 flex flex-wrap items-end gap-2">
                  <ActionForm action={decideVisit} submit="Save client">
                    {hidden}
                    <input type="hidden" name="decision" value="client" />
                    <div className="min-w-44">
                      <label className="label" htmlFor={`c-${key}`}>
                        Whose visit
                      </label>
                      <select id={`c-${key}`} name="client" className="input py-2" defaultValue="">
                        <option value="">Choose…</option>
                        {choices.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                        <option disabled>──────────</option>
                        {p.clients.filter((c) => !choices.some((x) => x.id === c.id)).map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </ActionForm>
                  {r.status === "different_site" &&
                    jc.map((c) => (
                      <ActionForm key={c} action={addClientSite} submit={`Link site to ${p.clientBy.get(c)!.name}`} plain>
                        <input type="hidden" name="client" value={c} />
                        <input type="hidden" name="geofence" value={r.geofence_id} />
                        <input type="hidden" name="role" value="site" />
                      </ActionForm>
                    ))}
                  <ActionForm action={decideVisit} submit="Mark wrong" plain>
                    {hidden}
                    <input type="hidden" name="decision" value="wrong" />
                  </ActionForm>
                </div>
              </li>
            );
          })}
          {!open.length && <li className="text-sm text-slate-500">Nothing to decide.</li>}
        </ul>
      </div>

      <div className="card" data-testid="sort-not-linked">
        <h2 className="font-bold">Customer sites with visits but no client ({notLinked.size})</h2>
        <p className="text-xs text-slate-500">Waiting time here uses the default free hours until the site has a client.</p>
        <ul className="text-sm">
          {[...notLinked.entries()].sort((a, b) => b[1].visits - a[1].visits).map(([g, n]) => (
            <li key={g} className="border-t border-slate-100 py-1">
              <span className="font-semibold">{siteName(n.name)}</span> · {n.visits} {n.visits === 1 ? "visit" : "visits"} · {hoursText(n.hours)}
            </li>
          ))}
          {!notLinked.size && <li className="text-slate-500">None.</li>}
        </ul>
      </div>

      <div className="card">
        <h2 className="font-bold">Decided ({decided.length})</h2>
        <ul className="text-sm">
          {decided.map((r) => (
            <li key={`${r.truck_id}-${r.geofence_id}-${r.arrived_date}`} className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 py-1">
              <span>
                <span className="font-semibold">{r.plate}</span> at {siteName(r.geofence_name)} · {formatDate(r.arrived_date)} ·{" "}
                {r.status === "marked_wrong" ? "marked wrong" : r.client_name}
              </span>
              <ActionForm action={decideVisit} submit="Undo" plain>
                <input type="hidden" name="truck" value={r.truck_id} />
                <input type="hidden" name="geofence" value={r.geofence_id} />
                <input type="hidden" name="date" value={r.arrived_date} />
                <input type="hidden" name="decision" value="clear" />
              </ActionForm>
            </li>
          ))}
          {!decided.length && <li className="text-slate-500">None.</li>}
        </ul>
      </div>
    </section>
  );
}
