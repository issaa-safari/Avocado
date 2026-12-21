// Run from the repo root: node supabase/rollback/stage2c-cleanup/test-rollback.mjs (needs local Postgres on 5432).
// Builds rb_before (all migrations before 20261225000100) and rb_after (all migrations + rollback) and compares
// function privileges, comments and the place column comment. They must be identical.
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
const before = await build("rb_before", (f) => f < "20261225000100");
const after = await build("rb_after", () => true);
let ok = true;
const check = (label, cond) => { console.log(cond ? "OK  " : "FAIL", label); ok &&= cond; };
const STATE = `select p.oid::regprocedure::text f, coalesce(p.proacl::text, '') acl, coalesce(obj_description(p.oid, 'pg_proc'), '') d
                 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'app') order by 1`;
const COL = `select coalesce(col_description('public.places'::regclass, attnum), '') d from pg_attribute
              where attrelid = 'public.places'::regclass and attname = 'wialon_geofence_id'`;
const can = (c, f) => c.query(`select has_function_privilege('authenticated', '${f}', 'execute') x`).then((r) => r.rows[0].x);
check("after the migration: users can't call the 3 retired functions",
  !(await can(after, "public.save_allocations(jsonb)")) && !(await can(after, "public.set_truck_status(uuid,uuid)")) && !(await can(after, "public.job_file_search(text)")));
await after.query(readFileSync(`${root}/supabase/rollback/stage2c-cleanup/rollback.sql`, "utf8"));
const [b, a] = [(await before.query(STATE)).rows, (await after.query(STATE)).rows];
const diff = b.filter((x, i) => JSON.stringify(x) !== JSON.stringify(a[i]));
check(`functions: same list, privileges and comments (${b.length} functions)`, b.length === a.length && diff.length === 0);
if (diff.length) console.log(diff.slice(0, 5));
check("places.wialon_geofence_id comment is back", (await before.query(COL)).rows[0].d === (await after.query(COL)).rows[0].d);
check("after the rollback: users can call them again", (await can(after, "public.save_allocations(jsonb)")) && (await can(after, "public.set_truck_status(uuid,uuid)")));
await before.end(); await after.end();
for (const d of ["rb_before", "rb_after"]) await adm.query(`drop database if exists ${d} with (force)`);
await adm.end();
console.log(ok ? "PASSED" : "FAILED"); process.exit(ok ? 0 : 1);
