import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addTruck, as, asFails, createUser, day, pool } from "./helpers";

// Stage 3: Ethos matching in the database. Each delivery note gets one link (level, method, GPS, decision);
// trips follow their note; job control confirms, chooses another line, rejects or resets.
const P = "KMT3";
let jc: string, dispatcher: string, finance: string;
let D: string, D1: string, D2: string, D3: string, RECENT: string, FROM: string, TO: string;
const T: Record<string, string> = {};
const C: Record<string, string> = {};
const JT: Record<string, string> = {};
let cancelledStatus: string;

async function userWith(perms: string[], name: string) {
  const { rows } = await pool.query(`insert into auth.users (email) values ($1) returning id`, [`${name.replace(/\W+/g, ".")}.${Math.random().toString(36).slice(2, 8)}@test.local`]);
  await pool.query(`insert into public.profiles (id, full_name, role, permissions, all_bases) values ($1, $2, null, $3, true)`, [rows[0].id, name, perms]);
  return rows[0].id as string;
}
async function job(date: string, client: string, type = "Transport / Delivery", opts: { to?: string; cancelled?: boolean } = {}) {
  return (await pool.query(
    `insert into public.allocation_jobs (date, base_id, client_id, job_type_id, to_place_id, status_id) values ($1, 'mombasa', $2, $3, $4, $5) returning id`,
    [date, client, JT[type], opts.to ?? null, opts.cancelled ? cancelledStatus : null])).rows[0].id as string;
}
async function line(jobId: string, truck: string, file: string | null = null) {
  return (await pool.query(`insert into public.allocation_trucks (job_id, truck_id, job_file) values ($1, $2, $3) returning id`, [jobId, truck, file])).rows[0].id as string;
}
async function note(name: string, truck: string | null, date: string, so: string | null, o: { slips?: string[]; cancelled?: boolean; consignee?: string } = {}) {
  await pool.query(
    `insert into public.ethos_delivery_notes (name, docstatus, status, so_name, truck_id, posting_date, slips, consignee, customer_name)
     values ($1, $2, $3, $4, $5, $6, $7, $8, '3M Autoports Msa KES AC')`,
    [name, o.cancelled ? 2 : 1, o.cancelled ? "Cancelled" : "To Bill", so, truck, date, o.slips ?? [], o.consignee ?? null]);
}
async function trip(name: string, dn: string, truck: string, nairobi: string, cancelled = false) {
  await pool.query(
    `insert into public.ethos_delivery_trips (name, docstatus, status, dn_name, truck_id, departure_time)
     values ($1, $2, $3, $4, $5, $6::timestamp at time zone 'Africa/Nairobi')`,
    [name, cancelled ? 2 : 1, cancelled ? "Cancelled" : "Completed", dn, truck, nairobi]);
}
async function slip(date: string, truck: string, lineId: string, slipNo: string) {
  const sr = (await pool.query(
    `insert into public.shift_reports (date, shift, base_id) values ($1, 'Day', 'mombasa')
     on conflict (date, shift, base_id) do update set shift = excluded.shift returning id`, [date])).rows[0].id;
  await pool.query(`insert into public.trip_lines (shift_report_id, truck_id, allocation_truck_id, trips, dn_or_gate_pass) values ($1, $2, $3, 1, $4)`,
    [sr, truck, lineId, slipNo]);
}
const apply = async () => (await pool.query(`select app.ethos_match_apply($1, $2, 'test') r`, [FROM, TO])).rows[0].r;
const link = async (kind: string, name: string) =>
  (await pool.query(`select *, unit_date::text ud, rec_date::text rd from public.ethos_links where kind = $1 and ethos_name = $2`, [kind, name])).rows[0];
async function committed(user: string, sql: string, params: unknown[]) {
  const c = await pool.connect();
  try {
    await c.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ sub: user, role: "authenticated" })]);
    return (await c.query(sql, params)).rows;
  } finally {
    await c.query(`select set_config('request.jwt.claims', '', false)`);
    c.release();
  }
}

beforeAll(async () => {
  D = await day(-20); D1 = await day(-19); D2 = await day(-18); D3 = await day(-17);
  RECENT = await day(-2); FROM = await day(-25); TO = await day(0);
  jc = await userWith(["job_control"], "JC Match");
  finance = await userWith(["reports", "dashboard", "history"], "Finance Match");
  dispatcher = await createUser("dispatcher", "mombasa", "Dispatcher Match");
  for (const r of (await pool.query(`select id, name from public.job_types`)).rows) JT[r.name] = r.id;
  cancelledStatus = (await pool.query(`select id from public.statuses where name = 'Cancelled'`)).rows[0].id;
  for (const n of ["Mavuno Fertilizers", "Bamburi Cement", "Apex Steel"]) C[n] = (await pool.query(`insert into public.clients (name) values ($1) returning id`, [`3M ${n}`])).rows[0].id;
  for (let i = 1; i <= 14; i++) T[i] = await addTruck(`${P}${String(i).padStart(2, "0")}A`);
  await pool.query(`update public.trucks set wialon_unit_id = (7730000 + substr(plate, 5, 2)::int)::text where id = any($1)`, [[T[7], T[8], T[12], T[13]]]);
});

afterAll(async () => {
  await pool.query(`delete from public.ethos_links where ethos_name like 'MAT-D_-2026-77%'`);
  await pool.query(`delete from public.trip_lines where truck_id = any($1)`, [Object.values(T)]);
  await pool.query(`delete from public.site_visits where truck_id = any($1)`, [Object.values(T)]);
  await pool.query(`delete from public.gps_daily where truck_id = any($1)`, [Object.values(T)]);
  await pool.query(`delete from public.allocation_jobs where id in (select job_id from public.allocation_trucks where truck_id = any($1))`, [Object.values(T)]);
  await pool.query(`delete from public.ethos_delivery_trips where name like 'MAT-DT-2026-77%'`);
  await pool.query(`delete from public.ethos_delivery_notes where name like 'MAT-DN-2026-77%'`);
  await pool.query(`delete from public.job_file_owners where job_file like 'SAL-ORD-2026-77%'`);
  await pool.query(`delete from public.trucks where id = any($1)`, [Object.values(T)]);
  await pool.query(`delete from public.clients where name like '3M %'`);
});

describe("levels", () => {
  beforeAll(async () => {
    // 1 slip: the shift report slip 04409 on D, the note (slip 4409) on D+1
    const l1 = await line(await job(D, C["Mavuno Fertilizers"]), T[1]);
    await slip(D, T[1], l1, "04409");
    await note("MAT-DN-2026-77001", T[1], D1, "SAL-ORD-2026-77001", { slips: ["4409"] });
    // 2 same job file, same day; and a note the day after (latest earlier line)
    await line(await job(D, C["Bamburi Cement"]), T[2], "SAL-ORD-2026-77002");
    await note("MAT-DN-2026-77002", T[2], D, "SAL-ORD-2026-77002");
    await note("MAT-DN-2026-77003", T[2], D2, "SAL-ORD-2026-77002-1");
    // 3 no file on the line, consignee agrees with the client
    await line(await job(D, C["Mavuno Fertilizers"]), T[3]);
    await note("MAT-DN-2026-77004", T[3], D, "SAL-ORD-2026-77004", { consignee: "MAVUNO FERTILIZERS LTD" });
    // 3 nothing agrees
    await line(await job(D, C["Apex Steel"]), T[4]);
    await note("MAT-DN-2026-77005", T[4], D, "SAL-ORD-2026-77005", { consignee: "ZEBRA TRADERS" });
    // 3 the line has another file
    await line(await job(D, C["Apex Steel"]), T[5], "SAL-ORD-2026-77099");
    await note("MAT-DN-2026-77006", T[5], D, "SAL-ORD-2026-77006");
    // no Job File in Ethos
    await line(await job(D, C["Apex Steel"]), T[6]);
    await note("MAT-DN-2026-77007", T[6], D, null);
    // cancelled job: no allocation; cancelled note, not linked: cancelled; a note with no truck
    await line(await job(D, C["Apex Steel"], "Transport / Delivery", { cancelled: true }), T[9], "SAL-ORD-2026-77008");
    await note("MAT-DN-2026-77008", T[9], D, "SAL-ORD-2026-77008");
    await note("MAT-DN-2026-77009", T[10], D, "SAL-ORD-2026-77009", { cancelled: true });
    await note("MAT-DN-2026-77010", null, D, "SAL-ORD-2026-77010");
    // cancelled note that matches: check; cancelled trip of an active note: check
    await line(await job(D3, C["Bamburi Cement"]), T[2], "SAL-ORD-2026-77011");
    await note("MAT-DN-2026-77011", T[2], D3, "SAL-ORD-2026-77011", { cancelled: true });
    await trip("MAT-DT-2026-77002", "MAT-DN-2026-77002", T[2], `${D} 09:00`, true);
    // trips follow their note; midnight in Nairobi
    await trip("MAT-DT-2026-77001", "MAT-DN-2026-77001", T[1], `${D1} 23:30`);
    await trip("MAT-DT-2026-77004", "MAT-DN-2026-77004", T[3], `${D1} 00:10`);
    // shunting is included
    await line(await job(D, C["Bamburi Cement"], "Container Shunting"), T[11], "SAL-ORD-2026-77012");
    await note("MAT-DN-2026-77012", T[11], D, "SAL-ORD-2026-77012");
    await apply();
  });

  it("SURE by slip within 3 days", async () => {
    expect(await link("note", "MAT-DN-2026-77001")).toMatchObject({ level: "sure", method: "slip number", ud: D, state: "auto" });
  });
  it("SURE by job file on the note's date, else the latest earlier day within 2 (amendments count)", async () => {
    expect(await link("note", "MAT-DN-2026-77002")).toMatchObject({ level: "sure", method: "job file", reason: "same job file, same day", ud: D });
    expect(await link("note", "MAT-DN-2026-77003")).toMatchObject({ level: "sure", reason: "same job file, latest earlier line", ud: D });
  });
  it("SUGGESTED only when the owner, route or description agrees; the file is offered, not written", async () => {
    expect(await link("note", "MAT-DN-2026-77004")).toMatchObject({ level: "suggested", suggest_file: "SAL-ORD-2026-77004" });
    expect((await pool.query(`select job_file from public.allocation_trucks where truck_id = $1`, [T[3]])).rows[0].job_file).toBeNull();
    expect(await link("note", "MAT-DN-2026-77005")).toMatchObject({ level: "check", reason: expect.stringMatching(/don't agree/) });
  });
  it("CHECK: a different job file, or no job file in Ethos", async () => {
    expect(await link("note", "MAT-DN-2026-77006")).toMatchObject({ level: "check", reason: expect.stringMatching(/SAL-ORD-2026-77099/) });
    expect(await link("note", "MAT-DN-2026-77007")).toMatchObject({ level: "check", reason: "no job file in Ethos" });
  });
  it("cancelled jobs are left out; cancelled notes: linked -> CHECK, not linked -> cancelled; no truck -> no allocation", async () => {
    expect((await link("note", "MAT-DN-2026-77008")).level).toBe("no_allocation");
    expect(await link("note", "MAT-DN-2026-77009")).toMatchObject({ level: "cancelled", cancelled: true });
    expect((await link("note", "MAT-DN-2026-77010")).level).toBe("no_allocation");
    expect(await link("note", "MAT-DN-2026-77011")).toMatchObject({ level: "check", cancelled: true, reason: expect.stringMatching(/cancelled in Ethos/) });
  });
  it("trips follow their note; a cancelled trip of an active note is CHECK; dates in Nairobi time", async () => {
    expect(await link("trip", "MAT-DT-2026-77001")).toMatchObject({ level: "sure", method: "via note MAT-DN-2026-77001", rd: D1 });
    expect(await link("trip", "MAT-DT-2026-77004")).toMatchObject({ level: "suggested", rd: D1 }); // 00:10 is the next day
    expect(await link("trip", "MAT-DT-2026-77002")).toMatchObject({ level: "check", reason: "trip cancelled, its delivery note is active" });
  });
  it("shunting is matched like any job", async () => {
    expect((await link("note", "MAT-DN-2026-77012")).level).toBe("sure");
  });
  it("a second run changes nothing and keeps one link per record; the matcher's work stays out of the audit log", async () => {
    expect((await apply()).changed).toBe(0);
    const n = (await pool.query(`select count(*)::int n from public.ethos_links where ethos_name = 'MAT-DN-2026-77001'`)).rows[0].n;
    expect(n).toBe(1);
    const h = (await pool.query(`select what from public.ethos_link_history h join public.ethos_links l on l.id = h.link_id where l.ethos_name = 'MAT-DN-2026-77001'`)).rows;
    expect(h.map((r) => r.what)).toEqual(["found"]);
    const audit = (await pool.query(`select count(*)::int n from public.audit_log where table_name = 'ethos_links'
                                      and row_id in (select id::text from public.ethos_links where ethos_name like 'MAT-D_-2026-77%')`)).rows[0].n;
    expect(audit).toBe(0);
  });
});

describe("who can see and decide", () => {
  it("only job control reads links; dispatchers, Finance and anon see nothing and can't decide", async () => {
    const seen = await as(jc, async (c) => (await c.query(`select count(*)::int n from public.ethos_links where ethos_name like 'MAT-DN-2026-77%'`)).rows[0].n);
    expect(seen).toBeGreaterThan(5);
    for (const u of [dispatcher, finance]) {
      expect(await as(u, async (c) => (await c.query(`select count(*)::int n from public.ethos_links`)).rows[0].n)).toBe(0);
      expect(await as(u, async (c) => (await c.query(`select count(*)::int n from public.ethos_link_history`)).rows[0].n)).toBe(0);
      expect(await asFails(u, `select * from public.ethos_link_list($1, $2)`, [FROM, TO])).toMatch(/Only job control/);
      expect(await asFails(u, `select * from public.truck_day_match_list($1, $2)`, [FROM, TO])).toMatch(/Only job control/);
      const id = (await link("note", "MAT-DN-2026-77004")).id;
      expect(await asFails(u, `select public.ethos_link_confirm($1)`, [id])).toMatch(/Only job control/);
      expect(await asFails(u, `select public.ethos_link_reject($1)`, [id])).toMatch(/Only job control/);
      expect(await asFails(u, `select public.ethos_match_now($1, $2)`, [FROM, TO])).toMatch(/Only job control/);
    }
    expect(await asFails(null, `select * from public.ethos_link_list($1, $2)`, [FROM, TO])).toMatch(/permission denied/);
    expect(await asFails(jc, `select app.ethos_match_apply($1, $2)`, [FROM, TO])).toMatch(/permission denied/);
    expect(await asFails(jc, `update public.ethos_links set level = 'sure'`)).toMatch(/permission denied/);
  });
});

describe("job control decisions", () => {
  it("confirm writes the note's Job File only on lines with none; the trip follows; the decision is kept with who made it, outside the audit log", async () => {
    const l = await link("note", "MAT-DN-2026-77004");
    const r = (await committed(jc, `select public.ethos_link_confirm($1, null, 'checked with the yard') r`, [l.id]))[0].r;
    expect(r).toMatchObject({ ok: true, job_file_written: true });
    expect((await pool.query(`select job_file from public.allocation_trucks where truck_id = $1`, [T[3]])).rows[0].job_file).toBe("SAL-ORD-2026-77004");
    expect(await link("note", "MAT-DN-2026-77004")).toMatchObject({ level: "sure", state: "confirmed", decided_by: jc, decision_note: "checked with the yard" });
    expect(await link("trip", "MAT-DT-2026-77004")).toMatchObject({ level: "sure", state: "confirmed" });
    const what = (await pool.query(`select what from public.ethos_link_history where link_id = $1 order by at, id`, [l.id])).rows.map((x) => x.what);
    expect(what).toContain("decision: confirmed");
    expect((await pool.query(`select by_user from public.ethos_link_history where link_id = $1 and what = 'decision: confirmed'`, [l.id])).rows[0].by_user).toBe(jc);
    expect((await pool.query(`select count(*)::int n from public.audit_log where table_name = 'ethos_links'`)).rows[0].n).toBe(0);
    // the matcher never replaces a confirmed link
    await apply();
    expect(await link("note", "MAT-DN-2026-77004")).toMatchObject({ state: "confirmed", level: "sure" });
  });

  it("a Job File chosen by staff is never replaced", async () => {
    const l = await link("note", "MAT-DN-2026-77006");
    const r = (await committed(jc, `select public.ethos_link_confirm($1) r`, [l.id]))[0].r;
    expect(r).toMatchObject({ ok: true, job_file_written: false, job_file_kept: "SAL-ORD-2026-77099" });
    expect((await pool.query(`select job_file from public.allocation_trucks where truck_id = $1`, [T[5]])).rows[0].job_file).toBe("SAL-ORD-2026-77099");
  });

  it("the cargo-owner rule still refuses a file of another client, and nothing is written", async () => {
    await pool.query(`insert into public.job_file_owners (job_file, client_id, reason) values ('SAL-ORD-2026-77005', $1, 'test')`, [C["Bamburi Cement"]]);
    const l = await link("note", "MAT-DN-2026-77005");
    const r = (await committed(jc, `select public.ethos_link_confirm($1) r`, [l.id]))[0].r;
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/cargo of 3M Bamburi Cement/);
    expect(await link("note", "MAT-DN-2026-77005")).toMatchObject({ state: "auto", level: "check" });
    expect((await pool.query(`select job_file from public.allocation_trucks where truck_id = $1`, [T[4]])).rows[0].job_file).toBeNull();
  });

  it("choose another line: only the same truck's lines in the week before the note", async () => {
    const l = await link("note", "MAT-DN-2026-77007");
    const other = (await pool.query(`select id from public.allocation_trucks where truck_id = $1`, [T[1]])).rows[0].id;
    expect((await committed(jc, `select public.ethos_link_confirm($1, $2) r`, [l.id, other]))[0].r).toMatchObject({ ok: false, error: "That line is another truck's." });
    const opts = await as(jc, async (c) => (await c.query(`select line_id from public.ethos_link_line_options($1)`, [l.id])).rows);
    expect(opts.length).toBe(1);
    expect((await committed(jc, `select public.ethos_link_confirm($1, $2) r`, [l.id, opts[0].line_id]))[0].r.ok).toBe(true);
    expect(await link("note", "MAT-DN-2026-77007")).toMatchObject({ state: "confirmed", level: "sure" });
  });

  it("not this truck: rejected stays rejected; back to automatic lets the matcher decide again", async () => {
    const l = await link("note", "MAT-DN-2026-77003");
    await committed(jc, `select public.ethos_link_reject($1, 'wrong truck')`, [l.id]);
    await apply();
    expect(await link("note", "MAT-DN-2026-77003")).toMatchObject({ state: "rejected", level: "sure" });
    const ready = await as(jc, async (c) => (await c.query(`select ready from public.ethos_link_list($1, $2) where ethos_name = 'MAT-DN-2026-77003'`, [FROM, TO])).rows[0].ready);
    expect(ready).toBe(false);
    await committed(jc, `select public.ethos_link_reset($1)`, [l.id]);
    expect(await link("note", "MAT-DN-2026-77003")).toMatchObject({ state: "auto", level: "sure" });
  });

  it("a confirmed note cancelled in Ethos moves to CHECK and keeps its confirmation", async () => {
    await pool.query(`update public.ethos_delivery_notes set docstatus = 2, status = 'Cancelled' where name = 'MAT-DN-2026-77004'`);
    await apply();
    expect(await link("note", "MAT-DN-2026-77004")).toMatchObject({ state: "confirmed", level: "check", cancelled: true });
    await pool.query(`update public.ethos_delivery_notes set docstatus = 1, status = 'To Bill' where name = 'MAT-DN-2026-77004'`);
    await apply();
    expect(await link("note", "MAT-DN-2026-77004")).toMatchObject({ state: "confirmed", level: "sure", cancelled: false });
  });
});

describe("GPS supports, never makes a match", () => {
  it("GPS disagrees: still SURE but not ready to bill until job control confirms; no GPS: not checked", async () => {
    const g = (await pool.query(`select coalesce(max(wialon_geofence_id), 0) + 900001 g from public.allocation_job_sites`)).rows[0].g;
    const j = await job(D, C["Bamburi Cement"]);
    await line(j, T[7], "SAL-ORD-2026-77020");
    await pool.query(`insert into public.allocation_job_sites (job_id, wialon_geofence_id) values ($1, $2)`, [j, g]);
    await note("MAT-DN-2026-77020", T[7], D, "SAL-ORD-2026-77020");
    const j2 = await job(D, C["Bamburi Cement"]);
    await line(j2, T[8], "SAL-ORD-2026-77021");
    await pool.query(`insert into public.allocation_job_sites (job_id, wialon_geofence_id) values ($1, $2)`, [j2, g]);
    await pool.query(`insert into public.site_visits (truck_id, geofence_id, geofence_name, site_type, arrived_at, left_at, hours)
                      values ($1, $2, 'Site', 'customer', ($3::date + time '10:00') at time zone 'Africa/Nairobi', ($3::date + time '12:00') at time zone 'Africa/Nairobi', 2)`, [T[8], g, D]);
    await note("MAT-DN-2026-77021", T[8], D, "SAL-ORD-2026-77021");
    await apply();
    expect(await link("note", "MAT-DN-2026-77020")).toMatchObject({ level: "sure", gps: "disagrees" });
    expect(await link("note", "MAT-DN-2026-77021")).toMatchObject({ level: "sure", gps: "agrees" });
    expect((await link("note", "MAT-DN-2026-77002")).gps).toBe("not_checked");
    const ready = async (n: string) =>
      as(jc, async (c) => (await c.query(`select ready from public.ethos_link_list($1, $2) where ethos_name = $3`, [FROM, TO, n])).rows[0].ready);
    expect(await ready("MAT-DN-2026-77020")).toBe(false);
    expect(await ready("MAT-DN-2026-77021")).toBe(true);
    await committed(jc, `select public.ethos_link_confirm(id) from public.ethos_links where ethos_name = 'MAT-DN-2026-77020'`, []);
    expect(await ready("MAT-DN-2026-77020")).toBe(true);
  });
});

describe("truck-days without a note", () => {
  it("covered by the earlier note, didn't move, may still come, no GPS, moved with no note, left out", async () => {
    // a 3-day trip of truck 12: note on day 1 only
    const to = (await pool.query(`select id from public.places order by name limit 1`)).rows[0]?.id ?? null;
    for (const d of [D, D1, D2]) await line(await job(d, C["Apex Steel"], "Transport / Delivery", { to }), T[12], d === D ? "SAL-ORD-2026-77030" : null);
    await note("MAT-DN-2026-77030", T[12], D, "SAL-ORD-2026-77030");
    // truck 13 (GPS): under 5 km on D, 80 km on D1
    await line(await job(D, C["Mavuno Fertilizers"]), T[13]);
    await line(await job(D1, C["Bamburi Cement"]), T[13]);
    await pool.query(`insert into public.gps_daily (truck_id, date, km) values ($1, $2, 2), ($1, $3, 80)`, [T[13], D, D1]);
    // truck 14 (no GPS): an old day and a recent day; and a standby day
    await line(await job(D, C["Mavuno Fertilizers"]), T[14]);
    await line(await job(RECENT, C["Mavuno Fertilizers"]), T[14]);
    await line(await job(D1, C["Mavuno Fertilizers"], "Standby"), T[14]);
    await apply();
    const rows = await as(jc, async (c) =>
      (await c.query(`select plate, date::text d, level, why, shunting from public.truck_day_match_list($1, $2) where plate like 'KMT3%'`, [FROM, TO])).rows);
    const why = (plate: string, d: string) => rows.find((r) => r.plate === plate && r.d === d);
    expect(why("KMT312A", D)).toMatchObject({ level: "sure", why: null });
    expect(why("KMT312A", D1)?.why).toBe("covered");
    expect(why("KMT312A", D2)?.why).toBe("covered");
    expect(why("KMT313A", D)?.why).toBe("not_moved");
    expect(why("KMT313A", D1)?.why).toBe("moved_no_note");
    expect(why("KMT314A", D)?.why).toBe("no_gps");
    expect(why("KMT314A", RECENT)?.why).toBe("may_come");
    expect(why("KMT314A", D1)?.why).toBe("left_out");
    expect(why("KMT311A", D)).toMatchObject({ level: "sure", shunting: true });
  });
});

describe("runs", () => {
  it("after a sync only changed records' dates are checked; the night run covers 60 days", async () => {
    await pool.query(`select app.ethos_match_run('full')`);
    await note("MAT-DN-2026-77040", T[6], RECENT, null);
    const r = (await pool.query(`select app.ethos_match_run('changed') r`)).rows[0].r;
    expect(r.records).toBeGreaterThan(0);
    expect(await link("note", "MAT-DN-2026-77040")).toMatchObject({ level: "no_allocation" });
    const runs = (await pool.query(`select mode, (date_to - date_from) span from app.match_runs order by id desc limit 2`)).rows;
    expect(runs[0].mode).toBe("changed");
    expect(runs[0].span).toBeLessThan(15);
    expect(runs[1]).toMatchObject({ mode: "full", span: 60 });
    expect((await pool.query(`select app.ethos_match_run('changed') r`)).rows[0].r.records).toBe(0);
  });
  it("job control can run a range now (up to 62 days)", async () => {
    expect((await committed(jc, `select public.ethos_match_now($1, $2) r`, [FROM, TO]))[0].r.ok).toBe(true);
    expect((await committed(jc, `select public.ethos_match_now($1, $2) r`, [await day(-90), TO]))[0].r).toMatchObject({ ok: false });
  });
});
