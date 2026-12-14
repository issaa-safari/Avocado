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

  const w = new Wialon();
  try {
    await w.login();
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
