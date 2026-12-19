// ethos-sync: copies Sales Orders (Job Files), Delivery Notes and Delivery Trips from Ethos into
// read-only tables through public.ethos_ingest. GET requests only: this app never writes to Ethos.
// No rates, amounts or totals are kept (see _shared/ethos-map.ts).
// Called by pg_cron (header x-gps-sync-secret, checked against Supabase Vault) or by a user with job_control.
// Body: {mode: "changed"}                      records modified since the last run (default)
//       {mode: "backfill", part: "orders"}     every open Sales Order, of any age
//       {mode: "backfill", part: "notes"|"trips", days?: 90}
import { createClient } from "npm:@supabase/supabase-js@2";
import { ethosConfigured, ethosGet } from "../_shared/ethos.ts";
import {
  ETHOS_FIELDS,
  type Doctype,
  mapDeliveryNote,
  mapDeliveryTrip,
  mapSalesOrder,
} from "../_shared/ethos-map.ts";
import { afterFailure, namesToRead, readWithRetry, type RetryRow } from "../_shared/ethos-retry.ts";

const PAGE = 500;
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const admin = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const path = (d: Doctype) => "/api/resource/" + encodeURIComponent(d);
type Doc = Record<string, unknown>;

async function allowed(req: Request): Promise<boolean> {
  const given = req.headers.get("x-gps-sync-secret");
  if (given) {
    const { data } = await admin().rpc("gps_secret_ok", { p_secret: given });
    return data === true;
  }
  const auth = req.headers.get("Authorization");
  if (!auth) return false;
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: auth } },
  });
  const { data: u } = await sb.auth.getUser();
  if (!u.user) return false;
  const { data: me } = await sb.from("profiles").select("active, permissions").eq("id", u.user.id).maybeSingle();
  return !!me?.active && (me.permissions ?? []).includes("job_control");
}

/** Every record of a doctype matching filters, paged, oldest change first. */
async function list(doctype: Doctype, filters: unknown[][]): Promise<Doc[]> {
  const out: Doc[] = [];
  for (let start = 0; ; start += PAGE) {
    const r = await ethosGet<{ data: Doc[] }>(path(doctype), {
      fields: ETHOS_FIELDS[doctype],
      filters,
      order_by: "modified asc",
      limit_start: start,
      limit_page_length: PAGE,
    });
    out.push(...(r.data ?? []));
    if ((r.data ?? []).length < PAGE) return out;
  }
}

/**
 * Full Sales Orders, for their item lines (quantity, unit, Ethos's own delivered quantity).
 * Each read is retried twice. Orders that still fail are kept in ethos_retry (tried first next run;
 * 404 = deleted in Ethos, not tried again) so they are never lost when "last modified" moves on.
 */
async function ordersWithItems(listed: string[], referenced: string[] = []) {
  const db = admin();
  const now = new Date();
  const { data: savedRows, error } = await db.from("ethos_retry").select("*");
  if (error) throw new Error(`ethos_retry: ${error.message}`);
  const saved = (savedRows ?? []) as RetryRow[];
  const byName = new Map(saved.map((r) => [r.name, r]));
  const out = [];
  const failed: string[] = [], notFound: string[] = [], recovered: string[] = [];
  for (const name of namesToRead(listed, referenced, saved, now)) {
    const r = await readWithRetry(() => ethosGet<{ data: Doc }>(`${path("Sales Order")}/${encodeURIComponent(name)}`));
    if (r.ok && r.doc?.data) {
      out.push(mapSalesOrder(r.doc.data));
      if (byName.has(name)) recovered.push(name);
      continue;
    }
    const fail = r.ok ? { notFound: false, error: "Ethos sent no data" } : r;
    const row = afterFailure(byName.get(name) ?? null, name, fail, now);
    const { error: e } = await db.from("ethos_retry").upsert(row);
    if (e) throw new Error(`ethos_retry: ${e.message}`);
    (row.state === "not_found" ? notFound : failed).push(name);
  }
  if (recovered.length) {
    const { error: e } = await db.from("ethos_retry").delete().in("name", recovered);
    if (e) throw new Error(`ethos_retry: ${e.message}`);
  }
  return { orders: out, retry: { failed, not_found: notFound, recovered } };
}

const maxModified = (docs: Doc[]) =>
  docs.reduce<string | null>((m, d) => (typeof d.modified === "string" && (!m || d.modified > m) ? d.modified : m), null);

/** Ethos keeps Nairobi local time: "YYYY-MM-DD HH:MM:SS". */
function ethosLocal(daysAgo: number): string {
  const t = new Date(Date.now() + 3 * 3600_000 - daysAgo * 86400_000);
  return t.toISOString().slice(0, 19).replace("T", " ");
}

async function changed() {
  const { data: st } = await admin().from("ethos_sync_state").select("doctype, last_modified");
  const since = (d: Doctype) => st?.find((s) => s.doctype === d)?.last_modified ?? ethosLocal(2);
  const so = await list("Sales Order", [["modified", ">=", since("Sales Order")]]);
  const dn = await list("Delivery Note", [["modified", ">=", since("Delivery Note")]]);
  const dt = await list("Delivery Trip", [["modified", ">=", since("Delivery Trip")]]);
  // A new note changes its Sales Order's delivered quantity; read those orders again too.
  const listed = so.map((d) => String(d.name));
  const referenced = dn.map((d) => d.custom_so).filter((x): x is string => typeof x === "string" && !!x);
  const state: Record<string, string> = {};
  for (const [k, docs] of [["Sales Order", so], ["Delivery Note", dn], ["Delivery Trip", dt]] as const) {
    const m = maxModified(docs as Doc[]);
    if (m) state[k] = m;
  }
  return {
    ...(await ordersWithItems(listed, referenced)),
    notes: dn.map(mapDeliveryNote),
    trips: dt.map(mapDeliveryTrip),
    state,
  };
}

async function backfill(part: string, days: number) {
  if (part === "orders") {
    const open = await list("Sales Order", [["docstatus", "=", 1], ["status", "not in", ["Completed", "Closed", "Cancelled"]]]);
    const recent = await list("Sales Order", [["creation", ">=", ethosLocal(days)]]);
    return { ...(await ordersWithItems([...open, ...recent].map((d) => String(d.name)))), notes: [], trips: [], state: {} };
  }
  if (part === "notes") {
    const dn = await list("Delivery Note", [["posting_date", ">=", ethosLocal(days).slice(0, 10)]]);
    return { orders: [], retry: null, notes: dn.map(mapDeliveryNote), trips: [], state: {} };
  }
  if (part === "trips") {
    const dt = await list("Delivery Trip", [["creation", ">=", ethosLocal(days)]]);
    return { orders: [], retry: null, notes: [], trips: dt.map(mapDeliveryTrip), state: {} };
  }
  throw new Error('part must be "orders", "notes" or "trips"');
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ ok: false, error: "POST only" }, 405);
  if (!(await allowed(req))) return json({ ok: false, error: "Not allowed." }, 403);
  if (!ethosConfigured()) return json({ ok: false, error: "Ethos key and secret are not set in Edge Function secrets." });
  const body = await req.json().catch(() => ({}));
  const mode = body?.mode === "backfill" ? "backfill" : "changed";
  const part = String(body?.part ?? "");
  const days = Math.min(Math.max(Number(body?.days) || 90, 1), 365);
  const db = admin();
  try {
    const got = mode === "backfill" ? await backfill(part, days) : await changed();
    // Ingest in slices so one call never carries thousands of rows.
    const results = [];
    // orders that could not be read (kept in ethos_retry), written to the sync log with the last slice
    const r = got.retry;
    const retryLog = r && (r.failed.length || r.not_found.length || r.recovered.length)
      ? { failed: r.failed, not_found: r.not_found, recovered: r.recovered }
      : null;
    const n = Math.max(got.orders.length, got.notes.length, got.trips.length);
    for (let i = 0; i < Math.max(n, 1); i += 300) {
      const last = i + 300 >= n;
      const { data, error } = await db.rpc("ethos_ingest", {
        p: {
          run: { mode: mode === "backfill" ? `backfill:${part}` : mode, detail: { slice: i / 300, ...(last && retryLog ? { retry: retryLog } : {}) } },
          orders: got.orders.slice(i, i + 300),
          notes: got.notes.slice(i, i + 300),
          trips: got.trips.slice(i, i + 300),
          state: last ? got.state : {},
        },
      });
      if (error) throw new Error(error.message);
      results.push(data);
    }
    return json({
      ok: true, mode, part: part || undefined, orders: got.orders.length, notes: got.notes.length, trips: got.trips.length, slices: results.length,
      ...(retryLog ? { orders_failed: retryLog.failed.length, orders_not_found: retryLog.not_found.length, orders_recovered: retryLog.recovered.length } : {}),
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await db.rpc("ethos_log_failure", { p_mode: mode, p_error: msg });
    return json({ ok: false, error: msg }, 500);
  }
});
