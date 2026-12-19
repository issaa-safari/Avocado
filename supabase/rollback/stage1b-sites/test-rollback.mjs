// Run from the repo root: node supabase/rollback/stage1b-sites/test-rollback.mjs (needs local Postgres on 5432).
// Builds rb_before (migrations before 20261222000100) and rb_after (all + rollback) and compares.
import pg from "pg";
import { readFileSync, readdirSync } from "node:fs";
const root = new URL("../../..", import.meta.url).pathname.replace(/\/$/, ""), base = "postgres://postgres:postgres@localhost:5432/";
const adm = new pg.Client(base + "postgres"); await adm.connect();
async function build(name, filter) {
  await adm.query(`drop database if exists ${name} with (force)`); await adm.query(`create database ${name}`);
  const c = new pg.Client(base + name); await c.connect();
  await c.query(readFileSync(`${root}/tests/db/supabase-shim.sql`, "utf8"));
  for (const f of readdirSync(`${root}/supabase/migrations`).filter((f) => f.endsWith(".sql")).sort().filter(filter))
    await c.query(readFileSync(`${root}/supabase/migrations/${f}`, "utf8"));
  await c.query(readFileSync(`${root}/supabase/seed.sql`, "utf8"));
  return c;
}
const RB = readFileSync(`${root}/supabase/rollback/stage1b-sites/rollback.sql`, "utf8");
const before = await build("rb_before", (f) => f < "20261222000100");
const after = await build("rb_after", () => true);
let ok = true;
const check = (label, cond) => { console.log(cond ? "OK  " : "FAIL", label); ok &&= cond; };
const n = async (c, q, p = []) => (await c.query(q, p)).rows[0].n;

// Data people would have entered with Stage 1B
await after.query(`insert into public.gps_geofences (wialon_id, name, site_type, shape, lat, lon, radius_m) values
  (7001, 'CUST - RB gate', 'customer', 'circle', -1.4, 37, 100), (7002, 'CUST - RB queue', 'customer', 'circle', -1.4, 37.001, 100)`);
const cl = (await after.query(`insert into public.clients (name, free_hours) values ('RB One', 3), ('RB Two', 3) returning id`)).rows.map((r) => r.id);
await after.query(`insert into public.client_geofences (client_id, wialon_geofence_id, role, free_hours) values ($1, 7001, 'site', 5), ($1, 7002, 'queue', null), ($2, 7001, 'site', null)`, cl);
const place = (await after.query(`insert into public.places (name) values ('RB Place') returning id`)).rows[0].id;
await after.query(`insert into public.place_geofences (place_id, wialon_geofence_id) values ($1, 7001)`, [place]);
await after.query(`insert into public.site_settings (wialon_geofence_id, area) values (7001, 'Athi River')`);
const truck = (await after.query(`insert into public.trucks (plate, base_id) values ('KRB401A', 'mombasa') returning id`)).rows[0].id;
await after.query(`insert into public.site_visits (truck_id, geofence_id, geofence_name, site_type, arrived_at, left_at, hours)
  values ($1, 7001, 'CUST - RB gate', 'customer', '2026-11-10 08:00+03', '2026-11-10 14:00+03', 6)`, [truck]);
await after.query(`insert into public.visit_decisions (truck_id, geofence_id, arrived_date, decision, client_id) values ($1, 7001, '2026-11-10', 'client', $2)`, [truck, cl[0]]);

// 1. Refuses while a site has two clients, and changes nothing
let refused = "";
try { await after.query(RB); } catch (e) { refused = e.message; await after.query("rollback"); }
check(`refuses with a shared site (${refused.slice(0, 80)})`, /more than one client: 7001/.test(refused));
check("nothing changed after the refusal", (await n(after, `select count(*)::int n from public.visit_decisions`)) === 1
  && (await n(after, `select count(*)::int n from public.client_site_visits where status is not null`)) === 1);

// 2. Keep one link, then roll back
await after.query(`delete from public.client_geofences where client_id = $1 and wialon_geofence_id = 7001`, [cl[1]]);
await after.query(RB);

const fn = `select string_agg(n.nspname||'.'||p.proname||'|'||md5(pg_get_functiondef(p.oid)), ',' order by 1) s
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','app') and p.prokind = 'f'`;
const fb = new Set((await before.query(fn)).rows[0].s.split(",")), fa = (await after.query(fn)).rows[0].s.split(",");
const fdiff = [...fa.filter((x) => !fb.has(x)), ...[...fb].filter((x) => !fa.includes(x))].map((x) => x.split("|")[0]);
check(`functions identical to before (${fdiff.join(",") || "no difference"})`, fdiff.length === 0);
const tbl = `select string_agg(table_name||':'||table_type, ',' order by 1) s from information_schema.tables where table_schema='public'`;
const tb = new Set((await before.query(tbl)).rows[0].s.split(",")), ta = (await after.query(tbl)).rows[0].s.split(",");
const tdiff = [...ta.filter((x) => !tb.has(x)), ...[...tb].filter((x) => !ta.includes(x))];
check(`public tables and views same as before (${tdiff.join(",") || "no difference"})`, tdiff.length === 0);
const view = `select pg_get_viewdef('public.client_site_visits'::regclass) s`;
check("client_site_visits identical to before", (await before.query(view)).rows[0].s === (await after.query(view)).rows[0].s);
const cols = `select string_agg(column_name||' '||data_type, ',' order by ordinal_position) s from information_schema.columns where table_schema='public' and table_name='client_geofences'`;
check("client_geofences columns same as before", (await before.query(cols)).rows[0].s === (await after.query(cols)).rows[0].s);
const cons = `select string_agg(conname||' '||pg_get_constraintdef(oid), ',' order by conname) s from pg_constraint where conrelid='public.client_geofences'::regclass`;
check("client_geofences constraints same as before (one client per site)", (await before.query(cons)).rows[0].s === (await after.query(cons)).rows[0].s);
const idx = `select string_agg(indexname, ',' order by indexname) s from pg_indexes where schemaname='public'`;
check("indexes same as before", (await before.query(idx)).rows[0].s === (await after.query(idx)).rows[0].s);
const trg = `select string_agg(c.relname||'.'||t.tgname, ',' order by c.relname||'.'||t.tgname) s from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where not t.tgisinternal and n.nspname='public'`;
check("triggers same as before", (await before.query(trg)).rows[0].s === (await after.query(trg)).rows[0].s);
const pol = `select string_agg(tablename||'.'||policyname, ',' order by tablename||'.'||policyname) s from pg_policies where schemaname='public'`;
check("policies same as before", (await before.query(pol)).rows[0].s === (await after.query(pol)).rows[0].s);
check("links kept: 2 rows, old view charges the gate to RB One",
  (await n(after, `select count(*)::int n from public.client_geofences where wialon_geofence_id in (7001, 7002)`)) === 2
  && (await after.query(`select client_name from public.client_site_visits where geofence_id = 7001`)).rows[0].client_name === "RB One");
check("copies kept in rollback_stage1b_sites (links with role and free hours, places, areas, decisions)",
  (await n(after, `select count(*)::int n from rollback_stage1b_sites.client_geofences where role = 'queue' or free_hours = 5`)) === 2
  && (await n(after, `select count(*)::int n from rollback_stage1b_sites.place_geofences`)) === 1
  && (await n(after, `select count(*)::int n from rollback_stage1b_sites.site_settings`)) === 1
  && (await n(after, `select count(*)::int n from rollback_stage1b_sites.visit_decisions`)) === 1);
check("the old single place link is untouched", (await n(after, `select count(*)::int n from public.places where wialon_geofence_id is null and name = 'RB Place'`)) === 1);
console.log(ok ? "ROLLBACK TEST PASSED" : "ROLLBACK TEST FAILED");
await before.end(); await after.end(); await adm.end();
process.exit(ok ? 0 : 1);
