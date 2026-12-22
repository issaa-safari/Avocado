import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addTruck, as, asFails, createUser, day, pool } from "./helpers";

// Stage 4: one line per job (Job File > allocation > trip > delivery note > invoice), its state, and totals that
// Home and Job control share.
const P = "KJL4";
let jc: string, dispatcher: string, finance: string;
let D: string, D1: string, D2: string, RECENT: string, FROM: string, TO: string;
const T: Record<number, string> = {};
const C: Record<string, string> = {};
const JT: Record<string, string> = {};
let cancelledStatus: string;

async function userWith(perms: string[], name: string) {
  const { rows } = await pool.query(`insert into auth.users (email) values ($1) returning id`, [`${name.replace(/\W+/g, ".")}.${Math.random().toString(36).slice(2, 8)}@test.local`]);
  await pool.query(`insert into public.profiles (id, full_name, role, permissions, all_bases) values ($1, $2, null, $3, true)`, [rows[0].id, name, perms]);
  return rows[0].id as string;
}
async function job(date: string, client: string, type = "Transport / Delivery", opts: { to?: string | null; cancelled?: boolean } = {}) {
  return (await pool.query(
    `insert into public.allocation_jobs (date, base_id, client_id, job_type_id, to_place_id, status_id) values ($1, 'mombasa', $2, $3, $4, $5) returning id`,
    [date, client, JT[type], opts.to ?? null, opts.cancelled ? cancelledStatus : null])).rows[0].id as string;
}
async function line(jobId: string, truck: string, file: string | null = null) {
  return (await pool.query(`insert into public.allocation_trucks (job_id, truck_id, job_file) values ($1, $2, $3) returning id`, [jobId, truck, file])).rows[0].id as string;
}
async function note(name: string, truck: string | null, date: string, so: string | null, o: { cancelled?: boolean; billed?: number; consignee?: string } = {}) {
  await pool.query(
    `insert into public.ethos_delivery_notes (name, docstatus, status, so_name, truck_id, posting_date, consignee, customer_name, per_billed)
     values ($1, $2, $3, $4, $5, $6, $7, '4J Autoports Msa KES AC', $8)`,
    [name, o.cancelled ? 2 : 1, o.cancelled ? "Cancelled" : "To Bill", so, truck, date, o.consignee ?? null, o.billed ?? 0]);
}
async function trips(date: string, truck: string, lineId: string, n: number) {
  const sr = (await pool.query(
    `insert into public.shift_reports (date, shift, base_id) values ($1, 'Day', 'mombasa')
     on conflict (date, shift, base_id) do update set shift = excluded.shift returning id`, [date])).rows[0].id;
  await pool.query(`insert into public.trip_lines (shift_report_id, truck_id, allocation_truck_id, trips) values ($1, $2, $3, $4)`, [sr, truck, lineId, n]);
}
const lines = async (who = jc) =>
  as(who, async (c) => Object.fromEntries((await c.query(`select * from public.job_lines($1, $2)`, [FROM, TO])).rows.map((r) => [r.key, r])) as Record<string, Record<string, number | string | null>>);
const totals = async (who = jc) => as(who, async (c) => (await c.query(`select public.job_control_totals($1, $2) t`, [FROM, TO])).rows[0].t);
const detail = async (key: string) =>
  as(jc, async (c) => (await c.query(`select kind, d::text, plate, name, level, why, trips, billed, ready, to_check from public.job_line_detail($1, $2, $3)`, [key, FROM, TO])).rows);

beforeAll(async () => {
  D = await day(-20); D1 = await day(-19); D2 = await day(-18); RECENT = await day(-2);
  FROM = await day(-25); TO = await day(0);
  jc = await userWith(["job_control"], "JC Lines");
  finance = await userWith(["reports", "dashboard", "history"], "Finance Lines");
  dispatcher = await createUser("dispatcher", "mombasa", "Dispatcher Lines");
  for (const r of (await pool.query(`select id, name from public.job_types`)).rows) JT[r.name] = r.id;
  cancelledStatus = (await pool.query(`select id from public.statuses where name = 'Cancelled'`)).rows[0].id;
  for (const n of ["Mavuno Fertilizers", "Bamburi Cement", "Apex Steel"]) C[n] = (await pool.query(`insert into public.clients (name) values ($1) returning id`, [`4J ${n}`])).rows[0].id;
  for (let i = 1; i <= 14; i++) T[i] = await addTruck(`${P}${String(i).padStart(2, "0")}A`);
  await pool.query(`update public.trucks set wialon_unit_id = (7740000 + substr(plate, 5, 2)::int)::text where id = any($1)`, [[T[5], T[6], T[13]]]);
  const to = (await pool.query(`select id from public.places order by name limit 1`)).rows[0]?.id ?? null;

  // F1 ready: SURE note, not billed; 2 trips on the shift report
  const l1 = await line(await job(D, C["Bamburi Cement"]), T[1], "SAL-ORD-2026-74001");
  await trips(D, T[1], l1, 2);
  await note("MAT-DN-2026-74001", T[1], D, "SAL-ORD-2026-74001");
  // a cancelled note of the same file does not block
  await note("MAT-DN-2026-74011", T[1], D, "SAL-ORD-2026-74001", { cancelled: true });
  // F2 invoiced: per_billed 100 on one note, an invoice line on the other
  await line(await job(D, C["Apex Steel"]), T[2], "SAL-ORD-2026-74002");
  await line(await job(D1, C["Apex Steel"]), T[2], "SAL-ORD-2026-74002");
  await note("MAT-DN-2026-74002", T[2], D, "SAL-ORD-2026-74002", { billed: 100 });
  await note("MAT-DN-2026-74012", T[2], D1, "SAL-ORD-2026-74002");
  await pool.query(`insert into public.ethos_sales_invoices (name, docstatus, status, customer_name, posting_date, so_name) values
    ('ACC-SINV-2026-74002', 1, 'Unpaid', '4J Apex Steel', $1, 'SAL-ORD-2026-74002')`, [D2]);
  await pool.query(`insert into public.ethos_invoice_items (invoice_name, idx, so_name, dn_name) values ('ACC-SINV-2026-74002', 1, 'SAL-ORD-2026-74002', 'MAT-DN-2026-74012')`);
  // F3 to match: the line has another file -> the note is CHECK
  await line(await job(D, C["Apex Steel"]), T[3], "SAL-ORD-2026-74099");
  await note("MAT-DN-2026-74003", T[3], D, "SAL-ORD-2026-74003");
  // F4: a billed note in CHECK does not count as "to match"
  await line(await job(D, C["Apex Steel"]), T[4], "SAL-ORD-2026-74098");
  await note("MAT-DN-2026-74004", T[4], D, "SAL-ORD-2026-74004", { billed: 100 });
  // moved with no note (GPS 80 km, old day), shunting: no Job File -> grouped per client, to match
  await line(await job(D, C["Mavuno Fertilizers"], "Container Shunting"), T[5]);
  await pool.query(`insert into public.gps_daily (truck_id, date, km) values ($1, $2, 80)`, [T[5], D]);
  // F6 multi-day trip of a GPS truck: note on day 1 only; days 2 and 3 are covered (not "to match")
  for (const d of [D, D1, D2]) {
    const l = await line(await job(d, C["Bamburi Cement"], "Transport / Delivery", { to }), T[6], "SAL-ORD-2026-74006");
    await pool.query(`insert into public.gps_daily (truck_id, date, km) values ($1, $2, 120)`, [T[6], d]);
    await trips(d, T[6], l, 1);
  }
  await note("MAT-DN-2026-74006", T[6], D, "SAL-ORD-2026-74006");
  // trip at 00:10 Nairobi belongs to the next day
  await pool.query(`insert into public.ethos_delivery_trips (name, docstatus, status, dn_name, truck_id, departure_time)
                    values ('MAT-DT-2026-74006', 1, 'Completed', 'MAT-DN-2026-74006', $1, ($2::date + time '00:10') at time zone 'Africa/Nairobi')`, [T[6], D1]);
  // no GPS, old day, no note: open (not to match); a recent day: note may still come (open)
  await line(await job(D, C["Apex Steel"]), T[7]);
  await line(await job(RECENT, C["Apex Steel"]), T[8]);
  // a fileless day linked to a SUGGESTED note joins the note's file
  await line(await job(D, C["Mavuno Fertilizers"]), T[9]);
  await note("MAT-DN-2026-74009", T[9], D, "SAL-ORD-2026-74009", { consignee: "4J MAVUNO FERTILIZERS" });
  // cancelled job: left out; standby: left out
  await line(await job(D, C["Apex Steel"], "Transport / Delivery", { cancelled: true }), T[10], "SAL-ORD-2026-74010");
  await line(await job(D, C["Apex Steel"], "Standby"), T[11]);
  // a note of a known truck with no allocation line
  await note("MAT-DN-2026-74013", T[12], D, "SAL-ORD-2026-74013");
  await pool.query(`select app.ethos_match_apply($1, $2, 'test')`, [FROM, TO]);
});

afterAll(async () => {
  const ids = Object.values(T);
  await pool.query(`delete from public.ethos_links where ethos_name like 'MAT-D_-2026-74%'`);
  await pool.query(`delete from public.trip_lines where truck_id = any($1)`, [ids]);
  await pool.query(`delete from public.gps_daily where truck_id = any($1)`, [ids]);
  await pool.query(`delete from public.allocation_jobs where id in (select job_id from public.allocation_trucks where truck_id = any($1))`, [ids]);
  await pool.query(`delete from public.ethos_invoice_items where invoice_name like 'ACC-SINV-2026-74%'`);
  await pool.query(`delete from public.ethos_sales_invoices where name like 'ACC-SINV-2026-74%'`);
  await pool.query(`delete from public.ethos_delivery_trips where name like 'MAT-DT-2026-74%'`);
  await pool.query(`delete from public.ethos_delivery_notes where name like 'MAT-DN-2026-74%'`);
  await pool.query(`delete from public.trucks where id = any($1)`, [ids]);
  await pool.query(`delete from public.clients where name like '4J %'`);
});

describe("one line per job", () => {
  it("ready to bill: every unbilled note SURE and ready; a cancelled note does not block; trips counted", async () => {
    const j = (await lines())["SAL-ORD-2026-74001"];
    expect(j).toMatchObject({ state: "ready", truck_days: 1, trips: 2, notes: 2, notes_cancelled: 1, notes_ready: 1, client: "4J Bamburi Cement" });
  });
  it("invoiced: billed by per_billed or an invoice line; the invoice is listed", async () => {
    const j = (await lines())["SAL-ORD-2026-74002"];
    expect(j).toMatchObject({ state: "invoiced", truck_days: 2, notes: 2, notes_billed: 2, invoices: "ACC-SINV-2026-74002" });
    const inv = (await detail("SAL-ORD-2026-74002")).filter((r) => r.kind === "invoice");
    expect(inv.map((r) => r.name)).toEqual(["ACC-SINV-2026-74002"]);
  });
  it("to match: a note to check; a billed note in CHECK does not count", async () => {
    const all = await lines();
    expect(all["SAL-ORD-2026-74003"]).toMatchObject({ state: "to_match", notes_to_check: 1 });
    expect(all["SAL-ORD-2026-74004"]).toMatchObject({ state: "invoiced", notes_to_check: 0 });
  });
  it("to match: a truck that moved with no note (shunting included), grouped as No Job File yet for its client", async () => {
    const j = (await lines())["none:4J Mavuno Fertilizers"];
    expect(j).toMatchObject({ state: "to_match", job_file: null, client: "4J Mavuno Fertilizers", moved_no_note: 1, truck_days: 1, days_no_file: 1 });
  });
  it("trips lasting several days: later days are covered, not to match; the 00:10 Ethos trip is on the next day", async () => {
    const j = (await lines())["SAL-ORD-2026-74006"];
    expect(j).toMatchObject({ truck_days: 3, trips: 3, moved_no_note: 0, state: "ready" });
    const d = await detail("SAL-ORD-2026-74006");
    expect(d.filter((r) => r.kind === "unit").map((r) => r.why)).toEqual([null, "covered", "covered"]);
    expect(d.find((r) => r.kind === "trip")).toMatchObject({ name: "MAT-DT-2026-74006", d: D1 });
  });
  it("no GPS and no note: open, not to match; a recent day: open (note may still come)", async () => {
    const j = (await lines())["none:4J Apex Steel"];
    expect(j).toMatchObject({ state: "open", truck_days: 2, moved_no_note: 0 });
    expect((await detail("none:4J Apex Steel")).map((r) => r.why).sort()).toEqual(["may_come", "no_gps"]);
  });
  it("a day with no Job File joins the job of its suggested note; cancelled and standby jobs are left out", async () => {
    const all = await lines();
    expect(all["SAL-ORD-2026-74009"]).toMatchObject({ state: "to_match", truck_days: 1, days_no_file: 1, notes_to_check: 1 });
    expect(all["SAL-ORD-2026-74010"]).toBeUndefined();
    const plates = (await detail("none:4J Apex Steel")).map((r) => r.plate);
    expect(plates).not.toContain("KJL411A");
  });
  it("a note of a known truck with no allocation line is to match", async () => {
    expect((await lines())["SAL-ORD-2026-74013"]).toMatchObject({ state: "to_match", notes_no_line: 1, truck_days: 0 });
  });
});

describe("totals agree", () => {
  it("the totals are the job lines counted, the same on every call", async () => {
    const all = Object.values(await lines());
    const t = await totals();
    const n = (s: string) => all.filter((j) => j.state === s).length;
    expect(t).toMatchObject({ jobs: all.length, to_match: n("to_match"), ready: n("ready"), invoiced: n("invoiced"), open: n("open") });
    expect(t.to_match + t.ready + t.invoiced + t.open).toBe(t.jobs);
    expect(Number(t.notes_ready)).toBe(all.reduce((s, j) => s + Number(j.notes_ready), 0));
    expect(await totals()).toEqual(t);
  });
});

describe("who can see", () => {
  it("job control only: dispatchers, Finance-type users and the public are refused; at most 62 days", async () => {
    for (const u of [dispatcher, finance]) {
      expect(await asFails(u, `select * from public.job_lines($1, $2)`, [FROM, TO])).toMatch(/Only job control/);
      expect(await asFails(u, `select public.job_control_totals($1, $2)`, [FROM, TO])).toMatch(/Only job control/);
      expect(await asFails(u, `select * from public.job_line_detail('SAL-ORD-2026-74002', $1, $2)`, [FROM, TO])).toMatch(/Only job control/);
    }
    expect(await asFails(null, `select public.job_control_totals($1, $2)`, [FROM, TO])).toMatch(/permission denied/);
    expect(await asFails(jc, `select * from app.job_line_items($1, $2)`, [FROM, TO])).toMatch(/permission denied/);
    expect(await asFails(jc, `select * from public.job_lines($1, $2)`, [await day(-90), TO])).toMatch(/62 days/);
  });
});
