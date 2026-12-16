// Admin-only, read-only look at one Ethos Delivery Note. Returns field NAMES (with labels and
// types from the doctype), never field values. For each field it also says whether it is filled
// and whether its value looks like a paper slip number (5 digits) or a plate, so the right fields
// can be chosen without showing any data.
import { createClient } from "npm:@supabase/supabase-js@2";
import { DN_PATH, ETHOS_URL, ethosConfigured, ethosGet } from "../_shared/ethos.ts";

// Document types this check may read (GET only). Field names, never values.
const DOCTYPES = ["Delivery Note", "Sales Order", "Delivery Trip"];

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
