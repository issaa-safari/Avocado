// Run from the repo root: node supabase/rollback/stage1a-invoices/test-rollback.mjs (needs local Postgres on 5432).
// Builds rb_before (migrations before 20261221000100) and rb_after (all + rollback) and compares.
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
const RB = readFileSync(`${root}/supabase/rollback/stage1a-invoices/rollback.sql`, "utf8");
const before = await build("rb_before", (f) => f < "20261221000100");
const after = await build("rb_after", () => true);
let ok = true;
const check = (label, cond) => { console.log(cond ? "OK  " : "FAIL", label); ok &&= cond; };

// data the new sync wrote
await after.query(`select public.ethos_ingest_extra($1::jsonb)`, [JSON.stringify({
  invoices: [{ name: "ACC-SINV-RB-1", docstatus: 1, customer_name: "RB PAYER", items: [{ idx: 1, plate: "KRB300A" }] }],
  customers: [{ name: "RB CUST", customer_name: "RB CUST" }],
  drivers: [{ name: "HR-DRI-RB-1", full_name: "RB DRIVER", status: "Active", phone: "0700" }],
})]);

await after.query(RB);
const fn = `select string_agg(n.nspname||'.'||p.proname||'|'||md5(pg_get_functiondef(p.oid)), ',' order by 1) s
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','app') and p.prokind = 'f'`;
const fb = new Set((await before.query(fn)).rows[0].s.split(",")), fa = (await after.query(fn)).rows[0].s.split(",");
const fdiff = [...fa.filter((x) => !fb.has(x)), ...[...fb].filter((x) => !fa.includes(x))].map((x) => x.split("|")[0]);
check(`functions identical to before (${fdiff.join(",") || "no difference"})`, fdiff.length === 0);
const tbl = `select string_agg(table_name, ',' order by 1) s from information_schema.tables where table_schema='public'`;
const tb = new Set((await before.query(tbl)).rows[0].s.split(",")), ta = (await after.query(tbl)).rows[0].s.split(",");
const tdiff = [...ta.filter((x) => !tb.has(x)), ...[...tb].filter((x) => !ta.includes(x))];
check(`public tables same as before (${tdiff.join(",") || "no difference"})`, tdiff.length === 0);
const trg = `select string_agg(c.relname||'.'||t.tgname, ',' order by 1) s from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where not t.tgisinternal and n.nspname='public'`;
check("triggers same as before", (await before.query(trg)).rows[0].s === (await after.query(trg)).rows[0].s);
const n = async (q) => (await after.query(q)).rows[0].n;
check("copies kept in rollback_stage1a_invoices",
  (await n(`select count(*)::int n from rollback_stage1a_invoices.ethos_sales_invoices`)) === 1
  && (await n(`select count(*)::int n from rollback_stage1a_invoices.ethos_invoice_items`)) === 1
  && (await n(`select count(*)::int n from rollback_stage1a_invoices.ethos_customers`)) === 1
  && (await n(`select count(*)::int n from rollback_stage1a_invoices.ethos_drivers`)) === 1);
check("adding a truck still works (old link function)", !!(await after.query(`insert into public.trucks (plate, base_id) values ('KRB300A','mombasa') returning id`)).rows[0].id);
check("spellings kept", (await n(`select count(*)::int n from public.client_ethos_names where ethos_name in ('RB PAYER','RB CUST')`)) === 2);
console.log(ok ? "ROLLBACK TEST PASSED" : "ROLLBACK TEST FAILED");
await before.end(); await after.end(); await adm.end();
process.exit(ok ? 0 : 1);
