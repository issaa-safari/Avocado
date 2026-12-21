// Run from the repo root: node supabase/rollback/stage3-matching/test-rollback.mjs (needs local Postgres on 5432).
// Builds rb_before (all migrations before 20261227000100) and rb_after (all migrations, some Stage 3 data, then the
// rollback) and compares functions (definitions, privileges, comments), triggers and columns. They must be identical,
// and the Stage 3 data must be kept in rollback_stage3a.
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
const before = await build("rb_before", (f) => f < "20261227000100");
const after = await build("rb_after", () => true);
let ok = true;
const check = (label, cond) => { console.log(cond ? "OK  " : "FAIL", label); ok &&= cond; };
const FUNCS = `select p.oid::regprocedure::text f, coalesce(p.proacl::text, '') acl, coalesce(obj_description(p.oid, 'pg_proc'), '') d,
                      md5(pg_get_functiondef(p.oid)) def
                 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'app') order by 1`;
const TRIG = `select tgrelid::regclass::text t, tgname from pg_trigger where not tgisinternal order by 1, 2`;
const COLS = `select table_name, column_name, data_type from information_schema.columns where table_schema = 'public' order by 1, 2`;


// some Stage 3 data in rb_after: a truck, a line with no Job File, a note; matched, then confirmed by job control
const tr = (await after.query(`insert into public.trucks (plate, base_id) values ('KRB301A', 'mombasa') returning id`)).rows[0].id;
const jt = (await after.query(`select id from public.job_types where name = 'Transport / Delivery'`)).rows[0].id;
const cl = (await after.query(`insert into public.clients (name) values ('RB Mavuno') returning id`)).rows[0].id;
const job = (await after.query(`insert into public.allocation_jobs (date, base_id, client_id, job_type_id) values (current_date - 3, 'mombasa', $1, $2) returning id`, [cl, jt])).rows[0].id;
await after.query(`insert into public.allocation_trucks (job_id, truck_id) values ($1, $2)`, [job, tr]);
await after.query(`insert into public.ethos_delivery_notes (name, docstatus, status, so_name, truck_id, posting_date, consignee)
                   values ('MAT-DN-2026-89301', 1, 'To Bill', 'SAL-ORD-2026-89301', $1, current_date - 3, 'RB MAVUNO')`, [tr]);
await after.query(`select app.ethos_match_apply(current_date - 5, current_date, 'test')`);
const link = (await after.query(`select id, level from public.ethos_links where ethos_name = 'MAT-DN-2026-89301'`)).rows[0];
check("after the migration: the note is SUGGESTED", link.level === "suggested");
const jcu = (await after.query(`insert into auth.users (email) values ('rb.jc@test.local') returning id`)).rows[0].id;
await after.query(`insert into public.profiles (id, full_name, role, permissions, all_bases) values ($1, 'RB JC', null, '{job_control}', true)`, [jcu]);
await after.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ sub: jcu, role: "authenticated" })]);
check("job control confirms", (await after.query(`select public.ethos_link_confirm($1) r`, [link.id])).rows[0].r.ok === true);
await after.query(`select set_config('request.jwt.claims', '', false)`);

await after.query(readFileSync(`${root}/supabase/rollback/stage3-matching/rollback.sql`, "utf8"));
const same = async (label, q) => {
  const [b, a] = [(await before.query(q)).rows, (await after.query(q)).rows];
  const diff = b.filter((x, i) => JSON.stringify(x) !== JSON.stringify(a[i])).concat(a.length > b.length ? a.slice(b.length) : []);
  check(`${label}: identical (${b.length})`, b.length === a.length && diff.length === 0);
  if (diff.length) console.log(diff.slice(0, 5));
};
await same("functions (definition, privileges, comments)", FUNCS);
await same("triggers", TRIG.replace("where not tgisinternal", "where not tgisinternal and tgrelid::regclass::text not like 'rollback_stage3.%'"));
await same("public columns", COLS);
check("links kept in rollback_stage3", (await after.query(`select count(*)::int n from rollback_stage3.ethos_links where state = 'confirmed'`)).rows[0].n === 1);
check("link history kept", (await after.query(`select count(*)::int n from rollback_stage3.ethos_link_history`)).rows[0].n >= 2);
check("run log kept", (await after.query(`select count(*)::int n from rollback_stage3.match_runs`)).rows[0].n === 1);
check("the confirmed Job File stays on the allocation", (await after.query(`select job_file from public.allocation_trucks where truck_id = $1`, [tr])).rows[0].job_file === "SAL-ORD-2026-89301");
check("allocations still save", (await after.query(`update public.allocation_trucks set remarks = 'after rollback' where truck_id = $1`, [tr])).rowCount === 1);
await before.end(); await after.end();
for (const d of ["rb_before", "rb_after"]) await adm.query(`drop database if exists ${d} with (force)`);
await adm.end();
console.log(ok ? "PASSED" : "FAILED"); process.exit(ok ? 0 : 1);
