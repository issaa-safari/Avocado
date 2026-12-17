// Run from the repo root: node supabase/rollback/phase1/test-rollback.mjs (needs local Postgres on 5432).
// Builds rb_before (migrations up to 20261217) and rb_after (all + rollback) and compares the 3 functions.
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
const before = await build("rb_before", (f) => f < "20261218");
const after = await build("rb_after", () => true);
// a Phase 1 row using a new reason, saved before the rollback
const t = (await after.query(`insert into public.trucks (plate, base_id) values ('KRB100A','nairobi') returning id`)).rows[0].id;
const sr = (await after.query(`insert into public.shift_reports (date, shift, base_id) values (current_date, 'Day', 'nairobi') returning id`)).rows[0].id;
await after.query(`insert into public.trip_lines (shift_report_id, truck_id, trips, units, unit_type, nil_reason) values ($1,$2,0,640,'bags','offloading')`, [sr, t]);
await after.query(readFileSync(`${root}/supabase/rollback/phase1/rollback.sql`, "utf8"));
const def = async (c, fn) => (await c.query(`select pg_get_functiondef(p.oid) d from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=$1`, [fn])).rows.map((r) => r.d).join();
let ok = true;
for (const fn of ["save_trip_lines", "fleet_status", "dashboard_trends"]) {
  const same = (await def(before, fn)) === (await def(after, fn));
  console.log(fn, same ? "same as before Phase 1" : "DIFFERENT"); ok &&= same;
}
const kept = (await after.query(`select nil_reason from public.trip_lines where truck_id=$1`, [t])).rows;
console.log("row kept:", JSON.stringify(kept));
ok &&= kept[0]?.nil_reason === "offloading";
try { await after.query(`insert into public.trip_lines (shift_report_id, truck_id, trips, nil_reason) values ($1,$2,0,'loading')`, [sr, t]); console.log("new 'loading' row: ACCEPTED (wrong)"); ok = false; }
catch (e) { console.log("new 'loading' row refused:", e.message.slice(0, 60)); }
const con = (a) => a.query(`select pg_get_constraintdef(oid) d from pg_constraint where conname='trip_lines_nil_reason_check'`).then((r) => r.rows[0].d);
console.log("constraint before:", await con(before)); console.log("constraint after: ", await con(after));
console.log("ethos_retry still there:", (await after.query(`select to_regclass('public.ethos_retry') r`)).rows[0].r);
console.log(ok ? "ROLLBACK TEST PASSED" : "ROLLBACK TEST FAILED");
await before.end(); await after.end();
await adm.query(`drop database rb_before with (force)`); await adm.query(`drop database rb_after with (force)`); await adm.end();
