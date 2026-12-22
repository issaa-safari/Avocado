// Run from the repo root: node supabase/rollback/stage4-job-lines/test-rollback.mjs (needs local Postgres on 5432).
// Builds rb_before (all migrations before 20261228000100) and rb_after (all migrations, some Stage 4, then the
// rollback) and compares functions (definitions, privileges, comments), triggers and columns. They must be identical,
// and the Stage 4 must be kept in rollback_stage3a.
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
const before = await build("rb_before", (f) => f < "20261228000100");
const after = await build("rb_after", () => true);
let ok = true;
const check = (label, cond) => { console.log(cond ? "OK  " : "FAIL", label); ok &&= cond; };
const FUNCS = `select p.oid::regprocedure::text f, coalesce(p.proacl::text, '') acl, coalesce(obj_description(p.oid, 'pg_proc'), '') d,
                      md5(pg_get_functiondef(p.oid)) def
                 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'app') order by 1`;
const TRIG = `select tgrelid::regclass::text t, tgname from pg_trigger where not tgisinternal order by 1, 2`;
const COLS = `select table_name, column_name, data_type from information_schema.columns where table_schema = 'public' order by 1, 2`;


// Stage 4 works in rb_after before the rollback
const jcu = (await after.query(`insert into auth.users (email) values ('rb4.jc@test.local') returning id`)).rows[0].id;
await after.query(`insert into public.profiles (id, full_name, role, permissions, all_bases) values ($1, 'RB4 JC', null, '{job_control}', true)`, [jcu]);
await after.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ sub: jcu, role: "authenticated" })]);
check("after the migration: totals answer", (await after.query(`select public.job_control_totals(current_date - 13, current_date) t`)).rows[0].t.jobs >= 0);
await after.query(`select set_config('request.jwt.claims', '', false)`);
const rowsBefore = (await after.query(`select (select count(*) from public.allocation_trucks) + (select count(*) from public.ethos_links) n`)).rows[0].n;

await after.query(readFileSync(`${root}/supabase/rollback/stage4-job-lines/rollback.sql`, "utf8"));
const same = async (label, q) => {
  const [b, a] = [(await before.query(q)).rows, (await after.query(q)).rows];
  const diff = b.filter((x, i) => JSON.stringify(x) !== JSON.stringify(a[i])).concat(a.length > b.length ? a.slice(b.length) : []);
  check(`${label}: identical (${b.length})`, b.length === a.length && diff.length === 0);
  if (diff.length) console.log(diff.slice(0, 5));
};
await same("functions (definition, privileges, comments)", FUNCS);
await same("triggers", TRIG);
await same("public columns", COLS);
check("no data touched", (await after.query(`select (select count(*) from public.allocation_trucks) + (select count(*) from public.ethos_links) n`)).rows[0].n === rowsBefore);
await before.end(); await after.end();
for (const d of ["rb_before", "rb_after"]) await adm.query(`drop database if exists ${d} with (force)`);
await adm.end();
console.log(ok ? "PASSED" : "FAILED"); process.exit(ok ? 0 : 1);
