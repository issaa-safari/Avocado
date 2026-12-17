// Run from the repo root: node supabase/rollback/stage1a/test-rollback.mjs (needs local Postgres on 5432).
// Builds rb_before (migrations before Stage 1A) and rb_after (all + rollback) and compares.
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
const RB = readFileSync(`${root}/supabase/rollback/stage1a/rollback.sql`, "utf8");
const before = await build("rb_before", (f) => f < "20261220000100");
const after = await build("rb_after", () => true);
let ok = true;
const check = (label, cond) => { console.log(cond ? "OK  " : "FAIL", label); ok &&= cond; };

// data people saved under Stage 1A
await after.query(`insert into public.ethos_sales_orders (name, docstatus, status, customer_name) values ('SAL-ORD-2026-00164',2,'Cancelled','X'),('SAL-ORD-2026-00164-1',1,'To Bill','X')`);
const drv = (await after.query(`insert into public.drivers (full_name) values ('RB Driver') returning id`)).rows[0].id;
await after.query(`insert into public.driver_ethos_ids (driver_id, ethos_id) values ($1, 'HR-DRI-1')`, [drv]);
await after.query(`update public.client_ethos_names set kind='not_owner', decided_at=now() where ethos_name='X'`);

// 1. refuses while an allocation holds an amended Job File, changing nothing
const job = (await after.query(`insert into public.allocation_jobs (date, base_id, client_id) values (current_date,'mombasa',(select id from public.clients limit 1)) returning id`)).rows[0].id;
const tr = (await after.query(`insert into public.trucks (plate, base_id) values ('KRB200A','mombasa') returning id`)).rows[0].id;
const line = (await after.query(`insert into public.allocation_trucks (job_id, date, base_id, truck_id, job_file) values ($1, current_date, 'mombasa', $2, 'SAL-ORD-2026-00164-1') returning id`, [job, tr])).rows[0].id;
let refused = false;
try { await after.query(RB); } catch (e) { refused = /amended Job Files/.test(e.message); await after.query("rollback"); }
check("refuses while an amended Job File is in use", refused);
check("nothing changed after the refusal", (await after.query(`select to_regclass('public.driver_ethos_ids') t`)).rows[0].t !== null);

// 2. runs once the line is changed
await after.query(`update public.allocation_trucks set job_file = null where id = $1`, [line]);
await after.query(RB);
const def = async (c, fn) => (await c.query(`select pg_get_functiondef(p.oid) d from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=$1`, [fn])).rows.map((r) => r.d).join();
check("set_job_file same as before Stage 1A", (await def(before, "set_job_file")) === (await def(after, "set_job_file")));
const con = async (c) => (await c.query(`select pg_get_constraintdef(oid) d from pg_constraint where conname='allocation_trucks_job_file_check'`)).rows[0].d;
check("job_file check same as before", (await con(before)) === (await con(after)));
const fns = async (c) => (await c.query(`select string_agg(n.nspname||'.'||p.proname, ',' order by 1) s from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','app')`)).rows[0].s;
const bset = new Set((await fns(before)).split(",")), aset = (await fns(after)).split(",");
const added = aset.filter((x) => !bset.has(x));
check(`only app.name_key left over (${added.join(",") || "none"})`, added.join() === "app.name_key");
const tbl = async (c) => (await c.query(`select string_agg(table_name, ',' order by 1) s from information_schema.tables where table_schema='public'`)).rows[0].s;
{ const b = new Set((await tbl(before)).split(",")), a = (await tbl(after)).split(","); const diff = [...a.filter((x) => !b.has(x)), ...[...b].filter((x) => !a.includes(x))]; check(`public tables same as before (${diff.join(",") || "no difference"})`, diff.length === 0); }
check("mapping kept in rollback_stage1a", (await after.query(`select count(*)::int n from rollback_stage1a.driver_ethos_ids`)).rows[0].n === 1
  && (await after.query(`select count(*)::int n from rollback_stage1a.client_ethos_names where kind='not_owner'`)).rows[0].n === 1);
check("imported driver kept", (await after.query(`select count(*)::int n from public.drivers where id=$1`, [drv])).rows[0].n === 1);
console.log(ok ? "ROLLBACK TEST PASSED" : "ROLLBACK TEST FAILED");
await before.end(); await after.end(); await adm.end();
process.exit(ok ? 0 : 1);
