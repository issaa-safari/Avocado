// Run from the repo root: node supabase/rollback/stage3a-owner/test-rollback.mjs (needs local Postgres on 5432).
// Builds rb_before (all migrations before 20261226000100) and rb_after (all migrations, some Stage 3A data, then the
// rollback) and compares functions (definitions, privileges, comments), triggers and columns. They must be identical,
// and the Stage 3A data must be kept in rollback_stage3a.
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
const before = await build("rb_before", (f) => f < "20261226000100");
const after = await build("rb_after", () => true);
let ok = true;
const check = (label, cond) => { console.log(cond ? "OK  " : "FAIL", label); ok &&= cond; };
const FUNCS = `select p.oid::regprocedure::text f, coalesce(p.proacl::text, '') acl, coalesce(obj_description(p.oid, 'pg_proc'), '') d,
                      md5(pg_get_functiondef(p.oid)) def
                 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'app') order by 1`;
const TRIG = `select tgrelid::regclass::text t, tgname from pg_trigger where not tgisinternal order by 1, 2`;
const COLS = `select table_name, column_name, data_type from information_schema.columns where table_schema = 'public' order by 1, 2`;

// some Stage 3A data in rb_after
const cl = (await after.query(`insert into public.clients (name) values ('RB Roofings') returning id`)).rows[0].id;
await after.query(`insert into public.ethos_sales_orders (name, docstatus, status, customer_name, consignee) values ('SAL-ORD-2026-89001', 1, 'To Deliver', 'RB Payer', 'RB ROOFINGS')`);
await after.query(`update public.client_ethos_names set kind = 'owner', client_id = $1, decided_at = now() where ethos_name = 'RB ROOFINGS'`, [cl]);
await after.query(`insert into public.client_ethos_names (source_system, ethos_name) values ('ethos-apft', 'RB ROOFINGS - 1')`);
await after.query(`insert into public.job_file_owners (job_file, client_id, reason) values ('SAL-ORD-2026-89001', $1, 'test')`, [cl]);
check("after the migration: the '- 1' spelling followed", (await after.query(`select kind from public.client_ethos_names where ethos_name = 'RB ROOFINGS - 1'`)).rows[0].kind === "owner");

await after.query(readFileSync(`${root}/supabase/rollback/stage3a-owner/rollback.sql`, "utf8"));
const same = async (label, q) => {
  const [b, a] = [(await before.query(q)).rows, (await after.query(q)).rows];
  const diff = b.filter((x, i) => JSON.stringify(x) !== JSON.stringify(a[i])).concat(a.length > b.length ? a.slice(b.length) : []);
  check(`${label}: identical (${b.length})`, b.length === a.length && diff.length === 0);
  if (diff.length) console.log(diff.slice(0, 5));
};
await same("functions (definition, privileges, comments)", FUNCS);
await same("triggers", TRIG);
await same("public columns", COLS);
check("owners set by job control kept in rollback_stage3a", (await after.query(`select count(*)::int n from rollback_stage3a.job_file_owners`)).rows[0].n === 1);
check("followed-spelling markers kept in rollback_stage3a", (await after.query(`select count(*)::int n from rollback_stage3a.client_ethos_names_auto_from`)).rows[0].n === 1);
check("decisions kept", (await after.query(`select count(*)::int n from public.client_ethos_names where ethos_name like 'RB ROOFINGS%' and kind = 'owner'`)).rows[0].n === 2);
check("Stage 2 rule back: the consignee counts", (await after.query(`select app.file_owner_clients('SAL-ORD-2026-89001') o`)).rows[0].o[0] === cl);
await before.end(); await after.end();
for (const d of ["rb_before", "rb_after"]) await adm.query(`drop database if exists ${d} with (force)`);
await adm.end();
console.log(ok ? "PASSED" : "FAILED"); process.exit(ok ? 0 : 1);
