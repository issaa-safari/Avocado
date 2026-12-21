// Run from the repo root: node supabase/rollback/stage2b-progress/test-rollback.mjs (needs local Postgres on 5432).
// Builds rb_before (migrations before 20261224000100, with the seed as it was) and rb_after (all + Stage 2B data
// + rollback) and compares functions, tables, columns, constraints, indexes, triggers (with their definitions) and policies.
import pg from "pg";
import { execSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
const root = new URL("../../..", import.meta.url).pathname.replace(/\/$/, ""), base = "postgres://postgres:postgres@localhost:5432/";
const adm = new pg.Client(base + "postgres"); await adm.connect();
async function build(name, filter, seed) {
  await adm.query(`drop database if exists ${name} with (force)`); await adm.query(`create database ${name}`);
  const c = new pg.Client(base + name); await c.connect();
  await c.query(readFileSync(`${root}/tests/db/supabase-shim.sql`, "utf8"));
  for (const f of readdirSync(`${root}/supabase/migrations`).filter((f) => f.endsWith(".sql")).sort().filter(filter))
    await c.query(readFileSync(`${root}/supabase/migrations/${f}`, "utf8"));
  await c.query(seed);
  return c;
}
const RB = readFileSync(`${root}/supabase/rollback/stage2b-progress/rollback.sql`, "utf8");
const oldSeed = execSync("git show 0784c72:supabase/seed.sql", { cwd: root }).toString();
const before = await build("rb_before", (f) => f < "20261224000100", oldSeed);
// "after" is built like production: the statuses exist before the migration runs
const after = await build("rb_after", (f) => f < "20261224000100", oldSeed);
await after.query(readFileSync(`${root}/supabase/migrations/20261224000100_truck_progress.sql`, "utf8"));
let ok = true;
const check = (label, cond) => { console.log(cond ? "OK  " : "FAIL", label); ok &&= cond; };
const n = async (c, q, p = []) => (await c.query(q, p)).rows[0].n;

check("on a database that already has the statuses: Back in Yard added at 7, steps and problems named",
  (await after.query(`select string_agg(name || ':' || coalesce(step, case when problem then 'problem' else '-' end), ',' order by sort_order) s from public.statuses`)).rows[0].s
  === "Allocated:allocated,Loading:loading,On Way:on_way,Arrived:arrived,Offloaded:offloaded,On Way Back:on_way_back,Back in Yard:back_in_yard,"
    + "Waiting Fuel:problem,In Yard - Repair:problem,Breakdown:problem,Standby:problem,Completed:-,Cancelled:-,Replaced:-");

// Data people (and GPS) would have entered with Stage 2B
const jt = (await after.query(`select id from public.job_types where name = 'Transport / Delivery'`)).rows[0].id;
const cl = (await after.query(`insert into public.clients (name, free_hours) values ('RB Owner', 3) returning id`)).rows[0].id;
const tr = (await after.query(`insert into public.trucks (plate, base_id) values ('KRB601A', 'mombasa'), ('KRB602A', 'mombasa'), ('KRB603A', 'mombasa') returning id`)).rows.map((r) => r.id);
const j1 = (await after.query(`insert into public.allocation_jobs (date, base_id, client_id, job_type_id) values (app.today(), 'mombasa', $1, $2) returning id`, [cl, jt])).rows[0].id;
const ls = [];
for (const t of tr) ls.push((await after.query(`insert into public.allocation_trucks (job_id, date, base_id, truck_id) values ($1, app.today(), 'mombasa', $2) returning id`, [j1, t])).rows[0].id);
await after.query(`select app.put_step($1, 'arrived', now() - interval '2 hours', 'staff')`, [ls[0]]);
await after.query(`select app.put_step($1, 'back_in_yard', now() - interval '1 hour', 'gps', 9999, 'RB YARD')`, [ls[1]]);
await after.query(`update public.allocation_trucks set problem_status_id = (select id from public.statuses where name = 'Breakdown'), problem_at = now() where id = $1`, [ls[2]]);
const statusBefore = (await after.query(`select string_agg(a.id || ':' || coalesce(s.name, '-'), ',' order by a.id) s from public.allocation_trucks a left join public.statuses s on s.id = a.truck_status_id where a.job_id = $1`, [j1])).rows[0].s;
const auditBefore = await n(after, `select count(*)::int n from public.audit_log`);

await after.query("begin"); await after.query(RB); await after.query("commit");

const fn = `select string_agg(n.nspname||'.'||p.proname||'|'||md5(pg_get_functiondef(p.oid)), ',' order by n.nspname||'.'||p.proname) s
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','app') and p.prokind = 'f'`;
const fb = new Set((await before.query(fn)).rows[0].s.split(",")), fa = (await after.query(fn)).rows[0].s.split(",");
const fdiff = [...fa.filter((x) => !fb.has(x)), ...[...fb].filter((x) => !fa.includes(x))].map((x) => x.split("|")[0]);
check(`functions identical to before, set_job_status and save_allocation_plan included (${fdiff.join(",") || "no difference"})`, fdiff.length === 0);
const grants = `select string_agg(p.proname || ':' || coalesce(array_to_string(p.proacl, ' '), ''), ',' order by p.proname) s from pg_proc p
  where p.pronamespace = 'public'::regnamespace and p.proname in ('save_allocation_plan', 'set_job_status')`;
check("grants on save_allocation_plan / set_job_status as before", (await before.query(grants)).rows[0].s === (await after.query(grants)).rows[0].s);
for (const [label, q] of [
  ["public and app tables and views", `select string_agg(table_schema||'.'||table_name||':'||table_type, ',' order by table_schema, table_name) s from information_schema.tables where table_schema in ('public','app')`],
  ["allocation_trucks / allocation_jobs / statuses columns", `select string_agg(table_name||'.'||column_name||' '||data_type, ',' order by table_name, ordinal_position) s from information_schema.columns where table_schema='public' and table_name in ('allocation_trucks','allocation_jobs','statuses')`],
  ["constraints", `select string_agg(conrelid::regclass||' '||conname||' '||pg_get_constraintdef(oid), ',' order by conrelid::regclass::text, conname) s from pg_constraint where connamespace='public'::regnamespace`],
  ["indexes", `select string_agg(indexname, ',' order by indexname) s from pg_indexes where schemaname='public'`],
  ["triggers (with definitions)", `select string_agg(pg_get_triggerdef(t.oid), ',' order by c.relname||'.'||t.tgname) s from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where not t.tgisinternal and n.nspname='public'`],
  ["policies", `select string_agg(tablename||'.'||policyname, ',' order by tablename||'.'||policyname) s from pg_policies where schemaname='public'`],
]) check(`${label} same as before`, (await before.query(q)).rows[0].s === (await after.query(q)).rows[0].s);

check("each truck keeps the status it had (Arrived, Back in Yard, job's)", (await after.query(`select string_agg(a.id || ':' || coalesce(s.name, '-'), ',' order by a.id) s from public.allocation_trucks a left join public.statuses s on s.id = a.truck_status_id where a.job_id = $1`, [j1])).rows[0].s === statusBefore);
check("copies kept in rollback_stage2b (3 trucks' progress, 2 steps, settings, statuses' steps)",
  (await n(after, `select count(*)::int n from rollback_stage2b.allocation_truck_progress`)) === 3
  && (await n(after, `select count(*)::int n from rollback_stage2b.truck_steps`)) === 2
  && (await n(after, `select count(*)::int n from rollback_stage2b.progress_settings`)) === 1
  && (await n(after, `select count(*)::int n from rollback_stage2b.statuses_steps where step is not null`)) === 7);
check("audit history untouched", (await n(after, `select count(*)::int n from public.audit_log`)) >= auditBefore);
const r = (await after.query(`select public.save_allocation_plan('{"date":"2026-11-20","base_id":"mombasa","jobs":[]}'::jsonb) r`)).rows[0].r;
check(`the Stage 2 save runs again (no user signed in here, so it refuses: ${JSON.stringify(r.errors?.[0]?.message ?? r)})`, r.ok === false);
const s = (await after.query(`select public.set_job_status($1, (select id from public.statuses where name = 'Loading')) r`, [j1])).rows[0].r;
check(`the old set_job_status runs (refuses with no user: ${s.error})`, s.ok === false && /can't change this job/.test(s.error));
console.log(ok ? "ROLLBACK TEST PASSED" : "ROLLBACK TEST FAILED");
await before.end(); await after.end(); await adm.end();
process.exit(ok ? 0 : 1);
