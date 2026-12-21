// Admin-only, read-only look at one Ethos Delivery Note. Returns field NAMES (with labels and
// types from the doctype), never field values. For each field it also says whether it is filled
// and whether its value looks like a paper slip number (5 digits) or a plate, so the right fields
// can be chosen without showing any data.
import { createClient } from "npm:@supabase/supabase-js@2";
import { DN_PATH, ETHOS_URL, ethosConfigured, ethosGet } from "../_shared/ethos.ts";

// Document types this check may read (GET only). Field names, never values.
const DOCTYPES = ["Delivery Note", "Sales Order", "Delivery Trip", "Customer", "Sales Invoice", "Driver"];

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b, null, 1), { status, headers: { "Content-Type": "application/json" } });

type Doc = Record<string, unknown>;
const looks = (v: unknown): string | null => {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "string" && typeof v !== "number") return Array.isArray(v) ? `table(${v.length} rows)` : typeof v;
  const s = String(v).trim();
  if (/^\d{4,6}$/.test(s)) return "4-6 digit number (slip-like)";
  if (/^K[A-Z]{2}\s?\d{3}[A-Z]$/i.test(s)) return "Kenyan plate";
  if (/^\d{4}-\d{2}-\d{2}( |T|$)/.test(s)) return "date";
  if (typeof v === "number") return "number";
  return "text";
};
const shape = (d: Doc) => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, looks(v)]));

Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: u } = await sb.auth.getUser();
  const { data: me } = u.user ? await sb.from("profiles").select("role, active").eq("id", u.user.id).maybeSingle() : { data: null };
  if (!me?.active || me.role !== "admin") return json({ ok: false, error: "Admins only." }, 403);
  if (!ethosConfigured()) return json({ ok: false, host: ETHOS_URL, error: "ETHOS_API_KEY / ETHOS_API_SECRET not set in Edge Function secrets." });

  const body = await req.json().catch(() => ({}));
  try {
    if (body?.mode === "access") return json(await access());
    if (body?.mode === "rows") return json(await rows(String(body.doctype ?? ""), String(body.since ?? "")));
    if (body?.mode === "counts") return json(await counts(Array.isArray(body.dns) ? body.dns.map(String).slice(0, 40) : []));
    if (body?.mode === "coverage") return json(await coverage(String(body.since ?? "")));
    if (body?.mode === "refs") return json(await refs(Array.isArray(body.dns) ? body.dns.map(String).slice(0, 40) : []));
    const doctype = DOCTYPES.includes(body?.doctype) ? (body.doctype as string) : "Delivery Note";
    const path = "/api/resource/" + encodeURIComponent(doctype);
    const list = await ethosGet<{ data: { name: string }[] }>(path, { limit_page_length: 1, order_by: "modified desc" });
    const name = list.data?.[0]?.name;
    if (!name) return json({ ok: true, host: ETHOS_URL, doctype, records: 0 });
    const full = await ethosGet<{ data: Doc }>(`${path}/${encodeURIComponent(name)}`);
    const doc = full.data;
    const children: Record<string, Record<string, string | null>> = {};
    for (const [k, v] of Object.entries(doc)) {
      if (Array.isArray(v) && v[0] && typeof v[0] === "object") children[k] = shape(v[0] as Doc);
    }
    // doctype meta: labels and which fields are custom (not standard ERPNext)
    const meta = await ethosGet<{ docs?: { name: string; fields: { fieldname: string; label?: string; fieldtype: string; options?: string; is_custom_field?: number }[] }[] }>(
      "/api/method/frappe.desk.form.load.getdoctype",
      { doctype },
    ).catch((e) => ({ error: String(e) }) as { docs?: undefined; error: string });
    const labels: Record<string, string> = {};
    for (const d of meta.docs ?? []) for (const f of d.fields) labels[`${d.name}.${f.fieldname}`] = `${f.label ?? ""} [${f.fieldtype}${f.options && f.fieldtype === "Link" ? `→${f.options}` : ""}]${f.is_custom_field ? " CUSTOM" : ""}`;
    const total = await ethosGet<{ message: number }>("/api/method/frappe.client.get_count", { doctype }).catch(() => ({ message: null }));
    return json({
      ok: true,
      host: ETHOS_URL,
      doctype,
      total: total.message,
      note_fields: shape(doc),
      child_table_fields: children,
      labels,
    });
  } catch (e) {
    return json({ ok: false, host: ETHOS_URL, error: String((e as Error).message ?? e) });
  }
});

// Which fields hold the paper slip number? For known slip numbers from trip lines, count notes
// whose candidate field contains each one (counts only), and describe each field's FORMAT over the
// 300 newest notes (digits shown as 9, letters as A). No values are returned.
const CANDIDATES = ["name", "title", "lr_no", "po_no", "custom_delivery_note_ref", "custom_delivery_note_refs", "custom_bl_number", "custom_description"];
const fmt = (v: unknown) => (v === null || v === undefined || v === "" ? "(empty)" : String(v).trim().replace(/[0-9]/g, "9").replace(/[A-Za-z]/g, "A").slice(0, 24));
async function refs(dns: string[]) {
  const recent = await ethosGet<{ data: Record<string, unknown>[] }>(DN_PATH, {
    fields: [...CANDIDATES, "posting_date", "docstatus", "custom_vehicles", "vehicle_no", "driver", "customer"],
    order_by: "modified desc",
    limit_page_length: 300,
  });
  const formats: Record<string, Record<string, number>> = {};
  for (const n of recent.data) {
    for (const [k, v] of Object.entries(n)) {
      if (k === "posting_date") continue;
      const f = k === "docstatus" ? String(v) : fmt(v);
      (formats[k] ??= {})[f] = (formats[k][f] ?? 0) + 1;
    }
  }
  for (const k of Object.keys(formats)) {
    formats[k] = Object.fromEntries(Object.entries(formats[k]).sort((a, b) => b[1] - a[1]).slice(0, 8));
  }
  const dates = recent.data.map((n) => String(n.posting_date)).sort();
  const hits: Record<string, number> = {};
  for (const field of CANDIDATES.filter((c) => c !== "custom_description")) {
    let found = 0;
    for (const dn of dns) {
      const r = await ethosGet<{ data: unknown[] }>(DN_PATH, { filters: [[field, "like", `%${dn}%`]], fields: ["name"], limit_page_length: 5 });
      if (r.data.length) found++;
    }
    hits[field] = found;
  }
  return { ok: true, sample: recent.data.length, posting_dates: [dates[0], dates[dates.length - 1]], formats, slip_numbers_tried: dns.length, slip_numbers_found_in: hits };
}

// Coverage counts only (no values): how often the fields the flags would rely on are filled.
type F = [string, string, unknown?][];
const count = (doctype: string, filters: F) =>
  ethosGet<{ message: number }>("/api/method/frappe.client.get_count", { doctype, filters }).then((r) => r.message);
async function byStatus(doctype: string, base: F) {
  const r = await ethosGet<{ data: { status: string; n: number }[] }>("/api/resource/" + encodeURIComponent(doctype), {
    fields: ["status", "count(name) as n"], filters: base, group_by: "status", limit_page_length: 50,
  }).catch((e) => ({ data: [], error: String(e) }));
  return Object.fromEntries(r.data.map((x) => [x.status ?? "(empty)", x.n]));
}
async function counts(dns: string[]) {
  const day = (n: number) => new Date(Date.now() + 3 * 3600e3 - n * 86400e3).toISOString().slice(0, 10);
  const d90 = day(90), d3 = day(3);
  const DT = "Delivery Trip", DN = "Delivery Note", SO = "Sales Order";
  const t: F = [["creation", ">=", d90], ["docstatus", "<", 2]];
  const n: F = [["posting_date", ">=", d90], ["docstatus", "=", 1]];
  const set = (f: string): [string, string, unknown] => [f, "is", "set"];
  const trips = {
    since: d90,
    total: await count(DT, t),
    by_docstatus: { draft: await count(DT, [...t, ["docstatus", "=", 0]]), submitted: await count(DT, [...t, ["docstatus", "=", 1]]) },
    with_vehicle: await count(DT, [...t, set("vehicle")]),
    with_custom_vehicles: await count(DT, [...t, set("custom_vehicles")]),
    with_sales_order: await count(DT, [...t, set("custom_so")]),
    with_departure_time: await count(DT, [...t, set("departure_time")]),
    with_vehicle_so_and_departure: await count(DT, [...t, set("vehicle"), set("custom_so"), set("departure_time")]),
    with_delivery_note_link: await count(DT, [...t, set("custom_dn")]),
    with_dn_number_link: await count(DT, [...t, set("custom_dn_number")]),
    with_slip_ref: await count(DT, [...t, set("custom_delivery_note_ref")]),
    completed: await count(DT, [...t, ["status", "=", "Completed"]]),
    by_status: await byStatus(DT, t),
  };
  const notes = {
    since: d90,
    total_submitted: await count(DN, n),
    with_vehicle: await count(DN, [...n, set("custom_vehicles")]),
    with_sales_order: await count(DN, [...n, set("custom_so")]),
    with_vehicle_and_so: await count(DN, [...n, set("custom_vehicles"), set("custom_so")]),
    with_slip_refs: await count(DN, [...n, set("custom_delivery_note_refs")]),
    older_than_3_days: await count(DN, [...n, ["posting_date", "<", d3]]),
    older_than_3_days_fully_billed: await count(DN, [...n, ["posting_date", "<", d3], ["per_billed", ">=", 99.99]]),
    older_than_3_days_not_billed: await count(DN, [...n, ["posting_date", "<", d3], ["per_billed", "<", 0.01]]),
    by_status: await byStatus(DN, n),
  };
  const s: F = [["docstatus", "=", 1]];
  const orders = {
    submitted: await count(SO, s),
    drafts: await count(SO, [["docstatus", "=", 0]]),
    open: await count(SO, [...s, ["status", "not in", ["Completed", "Closed", "Cancelled"]]]),
    with_consignee: await count(SO, [...s, set("custom_consignee")]),
    with_bl: await count(SO, [...s, set("custom_bl_number")]),
    by_status: await byStatus(SO, s),
  };
  const found: Record<string, number> = {};
  for (const [dt, field, op] of [[DN, "custom_delivery_note_refs", "="], [DN, "custom_delivery_note_refs", "like"], [DT, "custom_delivery_note_ref", "="], [DT, "custom_delivery_note_ref", "like"]] as const) {
    let k = 0;
    for (const dn of dns) if ((await count(dt, [[field, op, op === "like" ? `%${dn}%` : dn]])) > 0) k++;
    found[`${dt}.${field} (${op === "=" ? "exact" : "contains"})`] = k;
  }
  return { ok: true, trips, notes, orders, slip_numbers: { tried: dns.length, found } };
}

// Rows for read-only analysis: identifying fields, dates, status and billing/delivery percentages.
// Never rates, amounts or totals.
const ROW_FIELDS: Record<string, string[]> = {
  "Delivery Note": ["name", "custom_vehicles", "vehicle_no", "custom_so", "posting_date", "posting_time", "creation", "status", "per_billed", "custom_delivery_note_refs", "customer_name", "docstatus"],
  "Delivery Trip": ["name", "vehicle", "custom_so", "custom_dn", "custom_delivery_note_ref", "departure_time", "creation", "status", "docstatus"],
  "Customer": ["name", "customer_name", "customer_group", "customer_type", "disabled", "creation", "modified"],
  "Sales Invoice": ["name", "customer", "customer_name", "posting_date", "due_date", "status", "docstatus", "is_return", "amended_from", "creation", "modified"],
  "Sales Order": ["name", "status", "per_billed", "per_delivered", "billing_status", "delivery_status", "customer_name", "custom_consignee", "transaction_date", "creation", "docstatus"],
};
async function rows(doctype: string, since: string) {
  const fields = ROW_FIELDS[doctype];
  if (!fields || !/^\d{4}-\d{2}-\d{2}$/.test(since)) return { ok: false, error: "doctype and since (yyyy-mm-dd) needed" };
  const out: Record<string, unknown>[] = [];
  for (let start = 0; ; start += 500) {
    const r = await ethosGet<{ data: Record<string, unknown>[] }>("/api/resource/" + encodeURIComponent(doctype), {
      fields, filters: [["creation", ">=", since], ["docstatus", "<", 2]], order_by: "creation asc", limit_start: start, limit_page_length: 500,
    });
    out.push(...r.data);
    if (r.data.length < 500 || out.length >= 20000) break;
  }
  return { ok: true, doctype, since, rows: out };
}

// Can the key read each document type? Counts and yes/no only, no values.
async function access() {
  const out: Record<string, unknown> = {};
  for (const doctype of ["Customer", "Sales Invoice", "Sales Order", "Delivery Note", "Delivery Trip", "Driver"]) {
    try {
      const n = await ethosGet<{ message: number }>("/api/method/frappe.client.get_count", { doctype });
      const one = await ethosGet<{ data: { name: string }[] }>("/api/resource/" + encodeURIComponent(doctype), { limit_page_length: 1 });
      out[doctype] = { list: true, count: n.message, sample_rows: one.data.length };
    } catch (e) {
      out[doctype] = { list: false, error: String((e as Error).message ?? e) };
    }
  }
  // Sales Invoice items carry the linked order and note; read only those link fields.
  try {
    const r = await ethosGet<{ data: Record<string, unknown>[] }>("/api/resource/" + encodeURIComponent("Sales Invoice"), {
      fields: ["name", "`tabSales Invoice Item`.sales_order", "`tabSales Invoice Item`.delivery_note"],
      filters: [["docstatus", "=", 1]], order_by: "modified desc", limit_page_length: 200,
    });
    out["Sales Invoice item links (200 newest item rows)"] = {
      with_sales_order: r.data.filter((x) => x.sales_order).length,
      with_delivery_note: r.data.filter((x) => x.delivery_note).length,
      rows: r.data.length,
    };
  } catch (e) {
    out["Sales Invoice item links"] = { error: String((e as Error).message ?? e) };
  }
  return { ok: true, host: ETHOS_URL, access: out };
}

// How often the note lines and trip stops are filled (Stage 3 planning). Counts and formats only, never values.
// Reads child-table fields through list queries (GET), like access() does for invoice lines.
const filled = (v: unknown) => v !== null && v !== undefined && v !== "" && v !== 0 && v !== "0";
async function listAll(doctype: string, fields: string[], filters: F): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (let start = 0; ; start += 500) {
    const r = await ethosGet<{ data: Record<string, unknown>[] }>("/api/resource/" + encodeURIComponent(doctype), {
      fields, filters, order_by: "name asc", limit_start: start, limit_page_length: 500,
    });
    out.push(...r.data);
    if (r.data.length < 500 || out.length >= 20000) return out;
  }
}
const tally = (rows: Record<string, unknown>[], keys: string[]) =>
  Object.fromEntries(keys.map((k) => [k, rows.filter((r) => filled(r[k])).length]));
const formats = (vals: unknown[]) => {
  const f: Record<string, number> = {};
  for (const v of vals) f[fmt(v)] = (f[fmt(v)] ?? 0) + 1;
  return Object.fromEntries(Object.entries(f).sort((a, b) => b[1] - a[1]).slice(0, 6));
};
const perParent = (rows: Record<string, unknown>[]) => {
  const n = new Map<string, number>();
  for (const r of rows) n.set(String(r.name), (n.get(String(r.name)) ?? 0) + 1);
  const h: Record<string, number> = {};
  for (const c of n.values()) h[c >= 5 ? "5+" : String(c)] = (h[c >= 5 ? "5+" : String(c)] ?? 0) + 1;
  return { parents: n.size, per_parent: h };
};
async function coverage(since: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) return { ok: false, error: "since (yyyy-mm-dd) needed" };
  const NI = "`tabDelivery Note Item`";
  const items = await listAll("Delivery Note", [
    "name", "custom_vehicles", "custom_so",
    `${NI}.custom_container_number as container`, `${NI}.custom_route as route`, `${NI}.against_sales_order as so`,
    `${NI}.so_detail as so_detail`, `${NI}.custom_vehicle as vehicle`, `${NI}.custom_driver as driver`,
    `${NI}.custom_trailer as trailer`, `${NI}.qty as qty`, `${NI}.uom as uom`,
  ], [["posting_date", ">=", since], ["docstatus", "=", 1]]);
  // per note: does each line's truck equal the note's truck, and its order the note's order (equality only)
  const byNote = new Map<string, Record<string, unknown>[]>();
  for (const r of items) byNote.set(String(r.name), [...(byNote.get(String(r.name)) ?? []), r]);
  let severalTrucks = 0, lineTruckDiffers = 0, lineOrderDiffers = 0;
  for (const rs of byNote.values()) {
    if (new Set(rs.map((r) => r.vehicle).filter(filled)).size > 1) severalTrucks++;
    if (rs.some((r) => filled(r.vehicle) && filled(r.custom_vehicles) && r.vehicle !== r.custom_vehicles)) lineTruckDiffers++;
    if (rs.some((r) => filled(r.so) && filled(r.custom_so) && r.so !== r.custom_so)) lineOrderDiffers++;
  }
  // the order lines the notes point to: is their container filled?
  const details = [...new Set(items.map((r) => r.so_detail).filter(filled).map(String))];
  const orders = [...new Set(items.map((r) => r.so).filter(filled).map(String))];
  // each order read whole (GET), like ethos-sync does; only whether each line has a container is kept
  const lineHasContainer = new Map<string, boolean>();
  let ordersFailed = 0;
  for (const so of orders.slice(0, 400)) {
    try {
      const d = await ethosGet<{ data: { items?: { name: string; custom_container_number?: unknown }[] } }>(
        "/api/resource/" + encodeURIComponent("Sales Order") + "/" + encodeURIComponent(so));
      for (const i of d.data.items ?? []) lineHasContainer.set(String(i.name), filled(i.custom_container_number));
    } catch {
      ordersFailed++;
    }
  }
  const pointed = details.filter((d) => lineHasContainer.has(d));
  const containerViaOrder = items.filter((r) => !filled(r.container) && filled(r.so_detail) && lineHasContainer.get(String(r.so_detail))).length;

  const ST = "`tabDelivery Stop`";
  let stops: Record<string, unknown>[] = [];
  let stopsHow = "list";
  try {
    stops = await listAll("Delivery Trip", [
      "name", "custom_dn", `${ST}.customer as customer`, `${ST}.address as address`, `${ST}.customer_address as customer_address`,
      `${ST}.lat as lat`, `${ST}.lng as lng`, `${ST}.visited as visited`, `${ST}.delivery_note as delivery_note`,
      `${ST}.estimated_arrival as estimated_arrival`,
    ], [["creation", ">=", since], ["docstatus", "<", 2]]);
  } catch {
    // each trip read whole (GET); only the stop fields are looked at
    stopsHow = "each trip read";
    const trips = await listAll("Delivery Trip", ["name", "custom_dn"], [["creation", ">=", since], ["docstatus", "<", 2]]);
    for (const t of trips.slice(0, 400)) {
      const d = await ethosGet<{ data: { delivery_stops?: Record<string, unknown>[] } }>(
        "/api/resource/" + encodeURIComponent("Delivery Trip") + "/" + encodeURIComponent(String(t.name))).catch(() => null);
      const ss = d?.data.delivery_stops ?? [];
      if (!ss.length) stops.push({ name: t.name, custom_dn: t.custom_dn });
      for (const x of ss) stops.push({ ...x, name: t.name, custom_dn: t.custom_dn });
    }
  }
  const realStops = stops.filter((r) => ["customer", "address", "customer_address", "delivery_note", "lat", "estimated_arrival"].some((k) => filled(r[k])));
  return {
    ok: true,
    since,
    note_lines: {
      lines: items.length,
      ...perParent(items),
      filled: tally(items, ["container", "route", "so", "so_detail", "vehicle", "driver", "trailer", "qty", "uom"]),
      container_formats: formats(items.filter((r) => filled(r.container)).map((r) => r.container)),
      notes_with_several_trucks: severalTrucks,
      notes_where_a_line_truck_differs_from_the_note: lineTruckDiffers,
      notes_where_a_line_order_differs_from_the_note: lineOrderDiffers,
      orders_read: Math.min(orders.length, 400) - ordersFailed,
      orders_failed: ordersFailed,
      order_lines_pointed_to: details.length,
      order_lines_found: pointed.length,
      order_lines_with_container: pointed.filter((d) => lineHasContainer.get(d)).length,
      lines_without_container_but_their_order_line_has_one: containerViaOrder,
    },
    trip_stops: {
      read_by: stopsHow,
      rows: stops.length,
      ...perParent(stops),
      rows_with_any_stop_data: realStops.length,
      filled: tally(stops, ["customer", "address", "customer_address", "lat", "lng", "visited", "delivery_note", "estimated_arrival"]),
      stop_note_equals_trip_note: stops.filter((r) => filled(r.delivery_note) && r.delivery_note === r.custom_dn).length,
    },
  };
}
