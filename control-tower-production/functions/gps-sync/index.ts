/* eslint-disable -- Deno source, kept exactly as deployed below line 2. */
// @ts-nocheck
// gps-sync: pulls from the Wialon Remote API and stores it through public.gps_ingest.
// Called by pg_cron (header x-control-tower-sync, checked against Supabase Vault) or by a signed-in admin.
// Body: {mode: "positions" | "today" | "yesterday" | "day", date?: "YYYY-MM-DD"}
import { createClient } from "npm:@supabase/supabase-js@2";
import { Wialon } from "../_shared/wialon.ts";
import {
  addNightKm,
  dayBounds,
  dayTemplate,
  nairobiDate,
  nightIntervals,
  nightTemplate,
  parseDay,
  type Row,
  type WialonZone,
  zoneShape,
} from "../_shared/wialon-parse.ts";

const RESOURCE = 28609794;
const GROUP = 28609795;

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

const admin = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

async function allowed(req: Request): Promise<boolean> {
  const given = req.headers.get("x-control-tower-sync");
  if (given) {
    const { data } = await admin().rpc("ct_sync_secret_ok", { p_secret: given });
    return data === true;
  }
  const auth = req.headers.get("Authorization");
  if (!auth) return false;
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: auth } },
  });
  const { data: u } = await sb.auth.getUser();
  if (!u.user) return false;
  const { data: me } = await sb.from("profiles").select("role, active, permissions").eq("id", u.user.id).maybeSingle();
  return !!me?.active && (me.role === "admin" || (me.permissions ?? []).includes("users"));
}

type Unit = { id: number; nm: string; pos?: { t: number; y: number; x: number; s: number } | null };

async function units(w: Wialon, withPos: boolean): Promise<Unit[]> {
  const r = await w.call<{ items: Unit[] }>("core/search_items", {
    spec: { itemsType: "avl_unit", propName: "sys_name", propValueMask: "*", sortType: "sys_name" },
    force: 1,
    flags: withPos ? 1025 : 1,
    from: 0,
    to: 0,
  });
  return r.items ?? [];
}

/** Street addresses for positions (Wialon's geocoder); null where it fails. */
async function addresses(w: Wialon, pts: { lat: number; lon: number }[]): Promise<(string | null)[]> {
  if (!pts.length || !w.userId) return pts.map(() => null);
  try {
    const coords = JSON.stringify(pts.map((p) => ({ lon: p.lon, lat: p.lat })));
    const url = `https://geocode-maps.wialon.com/hst-api.wialon.com/gis_geocode?coords=${encodeURIComponent(coords)}&flags=1490092032&uid=${w.userId}`;
    const res = await fetch(url);
    if (!res.ok) return pts.map(() => null);
    const a = (await res.json()) as unknown;
    return Array.isArray(a) ? pts.map((_, i) => (typeof a[i] === "string" && a[i] ? (a[i] as string) : null)) : pts.map(() => null);
  } catch {
    return pts.map(() => null);
  }
}

async function positions(w: Wialon) {
  const list = (await units(w, true)).filter((u) => u.pos && u.pos.t);
  const places = await addresses(w, list.map((u) => ({ lat: u.pos!.y, lon: u.pos!.x })));
  return list.map((u, i) => ({
    unit: String(u.id),
    at: new Date(u.pos!.t * 1000).toISOString(),
    lat: u.pos!.y,
    lon: u.pos!.x,
    speed: u.pos!.s ?? 0,
    place: places[i],
  }));
}

async function rows(w: Wialon, tableIndex: number, count: number): Promise<Row[]> {
  if (!count) return [];
  return await w.call<Row[]>("report/select_result_rows", {
    tableIndex,
    config: { type: "range", data: { from: 0, to: count - 1, level: 2 } },
  });
}

async function runReport(w: Wialon, template: unknown, from: number, to: number): Promise<Row[][]> {
  const r = await w.call<{ reportResult: { tables: { rows: number }[] } }>("report/exec_report", {
    reportResourceId: RESOURCE,
    reportTemplateId: 0,
    reportTemplate: template,
    reportObjectId: GROUP,
    reportObjectSecId: 0,
    interval: { from, to, flags: 0 },
  });
  const out: Row[][] = [];
  const tables = r.reportResult?.tables ?? [];
  for (let i = 0; i < tables.length; i++) out.push(await rows(w, i, tables[i].rows));
  await w.call("report/cleanup_result").catch(() => {});
  return out;
}

async function day(w: Wialon, date: string) {
  const now = Math.floor(Date.now() / 1000);
  const { from, to: dayEnd } = dayBounds(date);
  const to = Math.min(dayEnd, now);
  if (to <= from) return { geofences: [], daily: [], visits: [], events: [], stops: [], trips: [], from, to };

  const list = await units(w, false);
  const unitIdByName = new Map(list.map((u) => [u.nm.trim(), String(u.id)]));
  // 0x1f: name and type, points, bounds (the shapes are kept for the Geofence gaps page)
  const zones = await w.call<WialonZone[]>("resource/get_zone_data", { itemId: RESOURCE, flags: 0x1f });
  const zoneIdByName = new Map<string, number>();
  for (const z of zones) if (!zoneIdByName.has(z.n.trim())) zoneIdByName.set(z.n.trim(), z.id);
  const geozones = zones.map((z) => `gz${RESOURCE}_${z.id}:${z.ct}`).join(",") + ",";

  const tables = await runReport(w, dayTemplate(geozones), from, to);
  const night = new Map<string, number>();
  for (const i of nightIntervals(date, to)) {
    const [t] = await runReport(w, nightTemplate(), i.from, i.to);
    addNightKm(night, t ?? [], unitIdByName);
  }
  const parsed = parseDay(date, tables, night, unitIdByName, zoneIdByName, { to, now });
  return { geofences: zones.map(zoneShape), ...parsed, from, to };
}

Deno.serve(async (req) => {
  if(req.method !== "POST") return json({ok:false,error:"Method not allowed."},405);
  if (!(await allowed(req))) return json({ ok: false, error: "Not allowed." }, 403);
  const body = (await req.json().catch(() => ({}))) as { mode?: string; date?: string };
  const mode = body.mode ?? "today";
  const sb = admin();
  const w = new Wialon();
  try {
    await w.login();
    let payload: Record<string, unknown>;
    if (mode === "positions") {
      payload = { positions: await positions(w) };
    } else {
      const date =
        mode === "yesterday" ? nairobiDate(new Date(), -1)
        : mode === "day" && /^\d{4}-\d{2}-\d{2}$/.test(body.date ?? "") ? body.date!
        : nairobiDate();
      const d = await day(w, date);
      payload = { ...d, from: new Date(d.from * 1000).toISOString(), to: new Date(d.to * 1000).toISOString() };
      if (mode === "today") payload.positions = await positions(w);
    }
    payload.run = { mode: mode === "day" ? `day ${body.date}` : mode, from: payload.from ?? null, to: payload.to ?? null };
    const { data, error } = await sb.rpc("gps_ingest", { p: payload });
    if (error) throw new Error(error.message);
    // Stage 2B: truck steps from the new site visits. A failure here never fails the sync.
    if (mode !== "positions") {
      const steps = await sb.rpc("apply_gps_steps");
      return json({ ...data, steps: steps.error ? { ok: false, error: steps.error.message } : steps.data });
    }
    return json(data);
  } catch (e) {
    const msg = String((e as Error).message ?? e).replace(/(?:access_token|token|sid|authorization)\s*[:=]?\s*[A-Za-z0-9_.-]{16,}/gi,"[redacted]").slice(0,500);
    await sb.rpc("gps_log_failure", { p_mode: mode, p_error: msg });
    return json({ ok: false, error: msg }, 500);
  } finally {
    await w.logout();
  }
});
