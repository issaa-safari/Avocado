// Admin-only check that the Wialon token works. Reports only: connected or not, the Wialon user name,
// and how many units / which plates it can see. Never returns the token.
import { createClient } from "npm:@supabase/supabase-js@2";
import { Wialon } from "../_shared/wialon.ts";

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  // the caller must be an admin of the app
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: u } = await sb.auth.getUser();
  const { data: me } = u.user
    ? await sb.from("profiles").select("role, active").eq("id", u.user.id).maybeSingle()
    : { data: null };
  if (!me?.active || me.role !== "admin") return json({ ok: false, error: "Admins only." }, 403);

  const body = await req.json().catch(() => ({}));
  const w = new Wialon();
  try {
    await w.login();
    if (body?.mode === "zones") return json(await zones(w, Array.isArray(body.pairs) ? body.pairs : []));
    const units = await w.call<{ items: { id: number; nm: string }[]; totalItemsCount: number }>("core/search_items", {
      spec: { itemsType: "avl_unit", propName: "sys_name", propValueMask: "*", sortType: "sys_name" },
      force: 1,
      flags: 1,
      from: 0,
      to: 0,
    });
    const group = await w
      .call<{ item?: { nm: string; u?: number[] } }>("core/search_item", { id: 28609795, flags: 1 })
      .catch((e) => ({ error: String(e) }));
    const resource = await w
      .call<{ item?: { nm: string } }>("core/search_item", { id: 28609794, flags: 1 })
      .catch((e) => ({ error: String(e) }));
    const { data: trucks } = await sb.from("trucks").select("plate, wialon_unit_id").not("wialon_unit_id", "is", null);
    const ids = new Set(units.items.map((u) => String(u.id)));
    return json({
      ok: true,
      user: w.user,
      units: units.totalItemsCount,
      group: "item" in group && group.item ? { name: group.item.nm, units: group.item.u?.length ?? 0 } : group,
      resource: "item" in resource && resource.item ? resource.item.nm : resource,
      linked_trucks_found: (trucks ?? []).filter((t) => ids.has(t.wialon_unit_id)).length,
      linked_trucks_missing: (trucks ?? []).filter((t) => !ids.has(t.wialon_unit_id)).map((t) => t.plate),
    });
  } catch (e) {
    return json({ ok: false, error: String((e as Error).message ?? e) });
  } finally {
    await w.logout();
  }
});

// ---------------------------------------------------------------------------
// Read-only geofence shapes: where each geofence is, its size, and how much two geofences overlap.
// ---------------------------------------------------------------------------
type Pt = { x: number; y: number; r?: number };
type Zone = { id: number; n: string; t: number; w: number; ar?: number; p?: Pt[]; b?: { min_x: number; min_y: number; max_x: number; max_y: number; cen_x: number; cen_y: number } };
const RESOURCE = 28609794;
const M = 111320; // metres per degree of latitude
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.hypot((a.x - b.x) * M * Math.cos((a.y * Math.PI) / 180), (a.y - b.y) * M);
function segDist(p: Pt, a: Pt, b: Pt): number {
  const k = Math.cos((p.y * Math.PI) / 180);
  const [px, py, ax, ay, bx, by] = [p.x * k, p.y, a.x * k, a.y, b.x * k, b.y].map((v) => v * M);
  const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
function inside(z: Zone, pt: Pt): boolean {
  const p = z.p ?? [];
  if (z.t === 3) return p.length > 0 && dist(pt, p[0]) <= (p[0].r ?? z.w);
  if (z.t === 1) return p.some((a, i) => i > 0 && segDist(pt, p[i - 1], a) <= z.w / 2);
  let c = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    if ((p[i].y > pt.y) !== (p[j].y > pt.y) && pt.x < ((p[j].x - p[i].x) * (pt.y - p[i].y)) / (p[j].y - p[i].y) + p[i].x) c = !c;
  }
  return c;
}
/** Share of A's area that is also inside B (grid sample over A's bounds). */
function overlap(a: Zone, b: Zone): number {
  const bb = a.b!;
  let inA = 0, inBoth = 0;
  for (let i = 0; i < 60; i++) for (let j = 0; j < 60; j++) {
    const pt = { x: bb.min_x + ((i + 0.5) / 60) * (bb.max_x - bb.min_x), y: bb.min_y + ((j + 0.5) / 60) * (bb.max_y - bb.min_y) };
    if (inside(a, pt)) { inA++; if (inside(b, pt)) inBoth++; }
  }
  return inA ? Math.round((inBoth / inA) * 100) : 0;
}
async function zones(w: Wialon, pairs: [string, string][]) {
  const all = await w.call<Zone[]>("resource/get_zone_data", { itemId: RESOURCE, flags: 0x1f });
  const centres = all.map((z) => ({ lon: z.b?.cen_x ?? 0, lat: z.b?.cen_y ?? 0 }));
  let places: (string | null)[] = all.map(() => null);
  try {
    const url = `https://geocode-maps.wialon.com/hst-api.wialon.com/gis_geocode?coords=${encodeURIComponent(JSON.stringify(centres))}&flags=1490092032&uid=${w.userId}`;
    const r = await fetch(url);
    const a = r.ok ? ((await r.json()) as unknown) : null;
    if (Array.isArray(a)) places = all.map((_, i) => (typeof a[i] === "string" && a[i] ? a[i] : null));
  } catch { /* addresses are optional */ }
  const list = all.map((z, i) => {
    const b = z.b!;
    return {
      id: z.id,
      name: z.n.trim(),
      shape: z.t === 3 ? "circle" : z.t === 2 ? "polygon" : "line",
      lat: +b.cen_y.toFixed(5),
      lon: +b.cen_x.toFixed(5),
      radius_m: z.t === 3 ? Math.round(z.p?.[0]?.r ?? z.w) : undefined,
      area_km2: z.ar != null ? +(z.ar / 1e6).toFixed(3) : undefined,
      size_km: `${(dist({ x: b.min_x, y: b.cen_y }, { x: b.max_x, y: b.cen_y }) / 1000).toFixed(2)} × ${(dist({ x: b.cen_x, y: b.min_y }, { x: b.cen_x, y: b.max_y }) / 1000).toFixed(2)}`,
      address: places[i],
    };
  });
  const match = (q: string) => all.filter((z) => z.n.toLowerCase().includes(q.toLowerCase()));
  const seen = new Set<string>();
  const compared = [];
  for (const [qa, qb] of pairs) {
    for (const a of match(String(qa))) for (const b of match(String(qb))) {
      const key = [a.id, b.id].sort().join("-");
      if (a.id === b.id || seen.has(key)) continue;
      seen.add(key);
      compared.push({
        a: a.n.trim(), b: b.n.trim(),
        centres_apart_m: Math.round(dist({ x: a.b!.cen_x, y: a.b!.cen_y }, { x: b.b!.cen_x, y: b.b!.cen_y })),
        pct_of_a_inside_b: overlap(a, b),
        pct_of_b_inside_a: overlap(b, a),
      });
    }
  }
  return { ok: true, zones: list.length, compared, list };
}
