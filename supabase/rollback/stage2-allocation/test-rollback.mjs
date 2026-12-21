// Run from the repo root: node supabase/rollback/stage2-allocation/test-rollback.mjs (needs local Postgres on 5432).
// Builds rb_before (migrations before 20261223000100) and rb_after (all + Stage 2 data + rollback) and compares.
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
const RB = readFileSync(`${root}/supabase/rollback/stage2-allocation/rollback.sql`, "utf8");
const before = await build("rb_before", (f) => f < "20261223000100");
const after = await build("rb_after", () => true);
let ok = true;
const check = (label, cond) => { console.log(cond ? "OK  " : "FAIL", label); ok &&= cond; };
const n = async (c, q, p = []) => (await c.query(q, p)).rows[0].n;

// Data people would have entered with Stage 2
const jt = (await after.query(`select id from public.job_types order by name limit 1`)).rows[0].id;
const cl = (await after.query(`insert into public.clients (name, free_hours) values ('RB Owner', 3) returning id`)).rows[0].id;
const pl = (await after.query(`insert into public.places (name) values ('RB From'), ('RB To') returning id`)).rows.map((r) => r.id);
const tr = (await after.query(`insert into public.trucks (plate, base_id) values ('KRB501A', 'mombasa'), ('KRB502A', 'mombasa'), ('KRB503A', 'mombasa') returning id`)).rows.map((r) => r.id);
await after.query(`insert into public.ethos_sales_orders (name, docstatus, status, customer_name, consignee) values ('SAL-ORD-2026-89001', 1, 'To Deliver', 'RB Payer', 'RB Consignee')`);
await after.query(`insert into public.ethos_delivery_notes (name, docstatus, status, so_name, plate, truck_id, posting_date) values ('MAT-DN-2026-89001', 1, 'To Bill', 'SAL-ORD-2026-89001', 'KRB501A', $1, '2026-11-20')`, [tr[0]]);
const j1 = (await after.query(`insert into public.allocation_jobs (date, base_id, client_id, job_type_id) values ('2026-11-20', 'mombasa', $1, $2) returning id`, [cl, jt])).rows[0].id;
const j2 = (await after.query(`insert into public.allocation_jobs (date, base_id, job_type_id, from_place_id, to_place_id, client_unknown, instruction_by) values ('2026-11-20', 'mombasa', $1, $2, $3, true, 'Ops by phone') returning id`, [jt, pl[0], pl[1]])).rows[0].id;
const l1 = (await after.query(`insert into public.allocation_trucks (job_id, date, base_id, truck_id, job_file) values ($1, '2026-11-20', 'mombasa', $2, 'SAL-ORD-2026-89001') returning id`, [j1, tr[0]])).rows[0].id;
await after.query(`insert into public.allocation_trucks (job_id, date, base_id, truck_id, job_file_state) values ($1, '2026-11-20', 'mombasa', $2, 'none_yet')`, [j1, tr[1]]);
await after.query(`insert into public.allocation_trucks (job_id, date, base_id, truck_id, job_file_state) values ($1, '2026-11-20', 'mombasa', $2, 'not_sure')`, [j2, tr[2]]);
await after.query(`insert into public.allocation_job_sites (job_id, wialon_geofence_id) values ($1, 7001), ($1, 7002)`, [j1]);
await after.query(`insert into public.allocation_note_picks (line_id, kind, ethos_name) values ($1, 'note', 'MAT-DN-2026-89001')`, [l1]);
const auditBefore = await n(after, `select count(*)::int n from public.audit_log`);

await after.query("begin"); await after.query(RB); await after.query("commit");

const fn = `select string_agg(n.nspname||'.'||p.proname||'|'||md5(pg_get_functiondef(p.oid)), ',' order by n.nspname||'.'||p.proname) s
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','app') and p.prokind = 'f'`;
const fb = new Set((await before.query(fn)).rows[0].s.split(",")), fa = (await after.query(fn)).rows[0].s.split(",");
const fdiff = [...fa.filter((x) => !fb.has(x)), ...[...fb].filter((x) => !fa.includes(x))].map((x) => x.split("|")[0]);
check(`functions identical to before, set_job_file included (${fdiff.join(",") || "no difference"})`, fdiff.length === 0);
for (const [label, q] of [
  ["public tables and views", `select string_agg(table_name||':'||table_type, ',' order by table_name) s from information_schema.tables where table_schema='public'`],
  ["allocation_trucks / allocation_jobs columns", `select string_agg(table_name||'.'||column_name||' '||data_type, ',' order by table_name, ordinal_position) s from information_schema.columns where table_schema='public' and table_name in ('allocation_trucks','allocation_jobs')`],
  ["constraints", `select string_agg(conrelid::regclass||' '||conname||' '||pg_get_constraintdef(oid), ',' order by conrelid::regclass::text, conname) s from pg_constraint where connamespace='public'::regnamespace`],
  ["indexes", `select string_agg(indexname, ',' order by indexname) s from pg_indexes where schemaname='public'`],
  ["triggers", `select string_agg(c.relname||'.'||t.tgname, ',' order by c.relname||'.'||t.tgname) s from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where not t.tgisinternal and n.nspname='public'`],
  ["policies", `select string_agg(tablename||'.'||policyname, ',' order by tablename||'.'||policyname) s from pg_policies where schemaname='public'`],
]) check(`${label} same as before`, (await before.query(q)).rows[0].s === (await after.query(q)).rows[0].s);

check("trucks, jobs and the Job File kept", (await n(after, `select count(*)::int n from public.allocation_trucks where truck_id = any($1)`, [tr])) === 3
  && (await n(after, `select count(*)::int n from public.allocation_trucks where job_file = 'SAL-ORD-2026-89001'`)) === 1);
check("copies kept in rollback_stage2 (2 reasons, 1 client-not-known job, 2 sites, 1 note pick)",
  (await n(after, `select count(*)::int n from rollback_stage2.allocation_truck_states`)) === 2
  && (await n(after, `select count(*)::int n from rollback_stage2.allocation_job_unknown where instruction_by = 'Ops by phone' and id = $1`, [j2])) === 1
  && (await n(after, `select count(*)::int n from rollback_stage2.allocation_job_sites`)) === 2
  && (await n(after, `select count(*)::int n from rollback_stage2.allocation_note_picks`)) === 1);
check("audit history untouched", (await n(after, `select count(*)::int n from public.audit_log`)) >= auditBefore);
const r = (await after.query(`select public.set_job_file($1, null, false) r`, [l1])).rows[0].r;
check(`the old set_job_file runs (no user signed in here, so it refuses: ${r.error})`, r.ok === false && /can't change allocations/.test(r.error));
console.log(ok ? "ROLLBACK TEST PASSED" : "ROLLBACK TEST FAILED");
await before.end(); await after.end(); await adm.end();
process.exit(ok ? 0 : 1);
