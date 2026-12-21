import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PoolClient } from "pg";
import { addTruck, as, asFails, createUser, day, pool } from "./helpers";

// Stage 2B: truck progress steps, GPS steps (10-minute rule), problems, job following its trucks, still out.
let dispatcher: string, clerk: string, otherBase: string;
let today: string, yesterday: string, twoAgo: string, transport: string, shunting: string;
let oldStart: string;
const C: Record<string, string> = {};
const T: Record<string, string> = {};
const P: Record<string, string> = {};
const G = { LOAD: 9201, GATE: 9202, NAKURU: 9203, OTHER: 9204, YARD: 9205, QUEUE: 9206, SITE2: 9207 };

const H = 3600e3;
const ago = (hours: number) => new Date(Date.now() - hours * H).toISOString();
const nbiMidnight = (d: string) => new Date(`${d}T00:00:00+03:00`).getTime();
const at = (d: string, hours: number) => new Date(nbiMidnight(d) + hours * H).toISOString();

async function job(date: string, client: string | null, o: { from?: string; to?: string; sites?: number[]; status?: string; type?: string } = {}) {
  const status = o.status ? (await pool.query(`select id from public.statuses where name = $1`, [o.status])).rows[0].id : null;
  const id = (await pool.query(
    `insert into public.allocation_jobs (date, base_id, client_id, job_type_id, from_place_id, to_place_id, status_id)
     values ($1, 'mombasa', $2, $3, $4, $5, $6) returning id`,
    [date, client, o.type ?? transport, o.from ?? null, o.to ?? null, status])).rows[0].id as string;
  for (const s of o.sites ?? []) await pool.query(`insert into public.allocation_job_sites (job_id, wialon_geofence_id) values ($1, $2)`, [id, s]);
  return id;
}
async function put(jobId: string, truck: string, date: string) {
  return (await pool.query(`insert into public.allocation_trucks (job_id, date, base_id, truck_id) values ($1, $2, 'mombasa', $3) returning id`,
    [jobId, date, truck])).rows[0].id as string;
}
async function visit(truck: string, g: number, from: string, to: string | null) {
  const name = (await pool.query(`select name from public.gps_geofences where wialon_id = $1`, [g])).rows[0].name;
  await pool.query(
    `insert into public.site_visits (truck_id, geofence_id, geofence_name, site_type, arrived_at, left_at, hours, ongoing)
     values ($1, $2, $3, 'customer', $4, coalesce($5::timestamptz, now()), 0, $5::timestamptz is null)`,
    [truck, g, name, from, to]);
}
const gps = async (line: string) => (await pool.query(`select app.gps_steps_for_line($1) n`, [line])).rows[0].n as number;
const stepOf = async (line: string, c: PoolClient | typeof pool = pool) => (await c.query(`select app.line_step($1) s`, [line])).rows[0].s as string;
const steps = async (line: string) =>
  (await pool.query(`select step, source, note, site_name, at from public.truck_steps where line_id = $1 and kind = 'step' and voided_at is null order by at, created_at`, [line])).rows;
const jobStatus = async (jobId: string) =>
  (await pool.query(`select s.name from public.allocation_jobs j left join public.statuses s on s.id = j.status_id where j.id = $1`, [jobId])).rows[0].name as string | null;
const statusId = async (name: string) => (await pool.query(`select id from public.statuses where name = $1`, [name])).rows[0].id as string;

beforeAll(async () => {
  today = await day(0);
  yesterday = await day(-1);
  twoAgo = await day(-2);
  oldStart = (await pool.query(`select started_on::text d from app.progress_settings`)).rows[0].d;
  await pool.query(`update app.progress_settings set started_on = $1`, [await day(-10)]);
  dispatcher = await createUser("dispatcher", "mombasa", "Dispatcher 2B");
  clerk = await createUser("clerk", "mombasa", "Clerk 2B");
  otherBase = await createUser("dispatcher", "nairobi", "Dispatcher Nbi 2B");
  transport = (await pool.query(`select id from public.job_types where name = 'Transport / Delivery'`)).rows[0].id;
  shunting = (await pool.query(`select id from public.job_types where is_shunting order by name limit 1`)).rows[0].id;
  for (const n of ["Mavuno", "Apex", "KTDA"]) C[n] = (await pool.query(`insert into public.clients (name, free_hours) values ($1, 3) returning id`, [`2B ${n}`])).rows[0].id;
  for (const n of ["2B Port", "2B Athi River"]) P[n] = (await pool.query(`insert into public.places (name) values ($1) returning id`, [n])).rows[0].id;
  for (let i = 1; i <= 25; i++) T[`K2B${String(i).padStart(3, "0")}A`] = await addTruck(`K2B${String(i).padStart(3, "0")}A`);
  const g = (id: number, name: string, type: string) =>
    pool.query(`insert into public.gps_geofences (wialon_id, name, site_type, shape, lat, lon, radius_m) values ($1, $2, $3, 'circle', -1.4, 37, 200)`, [id, name, type]);
  await g(G.LOAD, "2B PORT GATE", "loading");
  await g(G.GATE, "2B MAVUNO GATE", "customer");
  await g(G.NAKURU, "2B MAVUNO NAKURU", "customer");
  await g(G.OTHER, "2B APEX COIL", "customer");
  await g(G.YARD, "2B NFT YARD", "yard");
  await g(G.QUEUE, "2B MAVUNO QUEUE", "customer");
  await g(G.SITE2, "2B KTDA SITE TWO", "customer");
  await pool.query(`insert into public.place_geofences (place_id, wialon_geofence_id) values ($1, $2)`, [P["2B Port"], G.LOAD]);
  await pool.query(`insert into public.client_geofences (client_id, wialon_geofence_id, role) values
    ($1, ${G.GATE}, 'site'), ($1, ${G.NAKURU}, 'site'), ($1, ${G.QUEUE}, 'queue'), ($2, ${G.OTHER}, 'site'), ($3, ${G.SITE2}, 'site'), ($3, ${G.GATE}, 'site')`,
    [C.Mavuno, C.Apex, C.KTDA]);
});

afterAll(async () => {
  const trucks = Object.values(T);
  await pool.query(`update app.progress_settings set started_on = $1`, [oldStart]);
  await pool.query(`delete from public.allocation_jobs where id in (select job_id from public.allocation_trucks where truck_id = any($1))`, [trucks]);
  await pool.query(`delete from public.site_visits where truck_id = any($1)`, [trucks]);
  await pool.query(`delete from public.gps_stops where truck_id = any($1)`, [trucks]);
  await pool.query(`delete from public.client_geofences where client_id = any($1)`, [Object.values(C)]);
  await pool.query(`delete from public.place_geofences where place_id = any($1)`, [Object.values(P)]);
  await pool.query(`delete from public.gps_geofences where wialon_id between 9201 and 9209`);
  await pool.query(`delete from public.trucks where id = any($1)`, [trucks]);
  await pool.query(`delete from public.places where id = any($1)`, [Object.values(P)]);
  await pool.query(`delete from public.clients where id = any($1)`, [Object.values(C)]);
});

describe("steps and statuses", () => {
  it("Back in Yard is a new step after On Way Back; fuel, repair, breakdown and standby are problems", async () => {
    const { rows } = await pool.query(`select name, step, problem from public.statuses where step is not null or problem order by sort_order`);
    expect(rows.map((r) => r.name)).toEqual(["Allocated", "Loading", "On Way", "Arrived", "Offloaded", "On Way Back", "Back in Yard",
      "Waiting Fuel", "In Yard - Repair", "Breakdown", "Standby"]);
    expect(rows.filter((r) => r.problem).map((r) => r.name)).toEqual(["Waiting Fuel", "In Yard - Repair", "Breakdown", "Standby"]);
  });
});

describe("staff tapping steps", () => {
  it("the next step is one tap; it records who and when, and the job follows its least-advanced truck", async () => {
    const j = await job(today, C.Mavuno, { status: "Allocated" });
    const a = await put(j, T.K2B001A, today), b = await put(j, T.K2B002A, today);
    await as(dispatcher, async (c) => {
      expect((await c.query(`select public.set_truck_step($1, 'loading') r`, [a])).rows[0].r).toEqual({ ok: true, step: "loading" });
      expect((await c.query(`select s.name from public.allocation_jobs j join public.statuses s on s.id = j.status_id where j.id = $1`, [j])).rows[0].name).toBe("Allocated");
      await c.query(`select public.set_truck_step($1, 'on_way')`, [a]);
      await c.query(`select public.set_truck_step($1, 'loading')`, [b]);
      expect((await c.query(`select s.name from public.allocation_jobs j join public.statuses s on s.id = j.status_id where j.id = $1`, [j])).rows[0].name).toBe("Loading");
      const r = (await c.query(`select step, source, by_name from public.truck_steps where line_id = $1 order by at`, [a])).rows;
      expect(r).toEqual([{ step: "loading", source: "staff", by_name: "Dispatcher 2B" }, { step: "on_way", source: "staff", by_name: "Dispatcher 2B" }]);
      expect(await stepOf(b, c)).toBe("loading");
    });
  });

  it("going back or re-timing a step needs a reason; the old step is kept as voided, not deleted", async () => {
    const j = await job(today, C.Mavuno);
    const a = await put(j, T.K2B003A, today);
    await as(dispatcher, async (c) => {
      await c.query(`select public.set_truck_step($1, 'arrived')`, [a]);
      const no = (await c.query(`select public.set_truck_step($1, 'on_way') r`, [a])).rows[0].r;
      expect(no).toMatchObject({ ok: false, needs_reason: true });
      expect(no.error).toMatch(/already at Arrived\. Say why/);
      const yes = (await c.query(`select public.set_truck_step($1, 'on_way', null, 'Tapped too early') r`, [a])).rows[0].r;
      expect(yes.ok).toBe(true);
      expect(await stepOf(a, c)).toBe("on_way");
      const all = (await c.query(`select step, voided_at is not null voided, reason from public.truck_steps where line_id = $1 order by created_at`, [a])).rows;
      expect(all).toEqual([{ step: "arrived", voided: true, reason: null }, { step: "on_way", voided: false, reason: "Tapped too early" }]);
    });
  });

  it("refuses a future time, and a step before the current one's time", async () => {
    const j = await job(today, C.Mavuno);
    const a = await put(j, T.K2B004A, today);
    await as(dispatcher, async (c) => {
      expect((await c.query(`select public.set_truck_step($1, 'loading', now() + interval '1 hour') r`, [a])).rows[0].r.error).toBe("That time is in the future.");
      await c.query(`select public.set_truck_step($1, 'arrived', now() - interval '1 hour')`, [a]);
      const r = (await c.query(`select public.set_truck_step($1, 'offloaded', now() - interval '2 hours') r`, [a])).rows[0].r;
      expect(r.error).toMatch(/^Offloaded can't be before Arrived/);
    });
  });

  it("wrong permissions: a clerk and another base's dispatcher can't move steps or set problems", async () => {
    const j = await job(today, C.Mavuno);
    const a = await put(j, T.K2B005A, today);
    for (const who of [clerk, otherBase]) {
      await as(who, async (c) => {
        expect((await c.query(`select public.set_truck_step($1, 'loading') r`, [a])).rows[0].r).toEqual({ ok: false, error: "You can't change this truck." });
        expect((await c.query(`select public.set_truck_problem($1, $2) r`, [a, await statusId("Breakdown")])).rows[0].r.ok).toBe(false);
      });
    }
    expect(await asFails(dispatcher, `insert into public.truck_steps (line_id, truck_id, date, base_id, step, at, source) values ($1, $2, $3, 'mombasa', 'loading', now(), 'staff')`,
      [a, T.K2B005A, today])).toMatch(/permission denied|row-level security/);
    expect(await asFails(dispatcher, `select public.apply_gps_steps()`)).toMatch(/permission denied/);
    expect(await asFails(otherBase, `select * from public.truck_progress($1, 'mombasa')`, [today])).toMatch(/Not allowed/);
  });

  it("a problem keeps the step; clearing it leaves the step as it was", async () => {
    const j = await job(today, C.Mavuno);
    const a = await put(j, T.K2B006A, today);
    await as(dispatcher, async (c) => {
      await c.query(`select public.set_truck_step($1, 'on_way')`, [a]);
      expect((await c.query(`select public.set_truck_problem($1, $2) r`, [a, await statusId("Breakdown")])).rows[0].r.ok).toBe(true);
      expect((await c.query(`select public.set_truck_problem($1, $2) r`, [a, await statusId("Loading")])).rows[0].r.error).toBe("Choose a problem from the list.");
      const p = (await c.query(`select * from public.truck_progress($1, 'mombasa') where line_id = $2`, [today, a])).rows[0];
      expect([p.step, p.problem]).toEqual(["on_way", "Breakdown"]);
      await c.query(`select public.set_truck_problem($1, null)`, [a]);
      const q = (await c.query(`select step, problem from public.truck_progress($1, 'mombasa') where line_id = $2`, [today, a])).rows[0];
      expect(q).toEqual({ step: "on_way", problem: null });
    });
  });

  it("the job's → next moves every truck forward to it, never back; all back in yard = Completed", async () => {
    const j = await job(today, C.Mavuno, { status: "Allocated" });
    const a = await put(j, T.K2B007A, today), b = await put(j, T.K2B008A, today);
    await as(dispatcher, async (c) => {
      await c.query(`select public.set_truck_step($1, 'arrived')`, [b]);
      await c.query(`select public.set_job_status($1, $2)`, [j, await statusId("On Way")]);
      expect([await stepOf(a, c), await stepOf(b, c)]).toEqual(["on_way", "arrived"]);
      await c.query(`select public.set_job_status($1, $2)`, [j, await statusId("Waiting Fuel")]);
      expect((await c.query(`select count(*)::int n from public.allocation_trucks where job_id = $1 and problem_status_id is not null`, [j])).rows[0].n).toBe(2);
      expect([await stepOf(a, c), await stepOf(b, c)]).toEqual(["on_way", "arrived"]);
      await c.query(`select public.set_truck_step($1, 'back_in_yard')`, [a]);
      await c.query(`select public.set_truck_step($1, 'back_in_yard')`, [b]);
      expect((await c.query(`select s.name from public.allocation_jobs j join public.statuses s on s.id = j.status_id where j.id = $1`, [j])).rows[0].name).toBe("Completed");
      expect((await c.query(`select count(*)::int n from public.allocation_trucks where job_id = $1 and finished_how = 'yard'`, [j])).rows[0].n).toBe(2);
    });
  });
});

describe("GPS steps (10 minutes inside)", () => {
  it("loading → on way → arrived → offloaded (GPS: left the client) → on way back → back in yard", async () => {
    const j = await job(today, C.Mavuno, { from: P["2B Port"], sites: [G.GATE], status: "Allocated" });
    const a = await put(j, T.K2B009A, today);
    const t = T.K2B009A;
    await visit(t, G.YARD, ago(9), ago(8.5));       // in the yard before loading: ignored
    await visit(t, G.LOAD, ago(8), ago(7));
    await visit(t, G.OTHER, ago(5), ago(4.95));     // passing Apex for 3 minutes: ignored
    await visit(t, G.GATE, ago(4), ago(2));
    await visit(t, G.YARD, ago(1), null);
    expect(await gps(a)).toBe(6);
    const s = await steps(a);
    expect(s.map((x) => x.step)).toEqual(["loading", "on_way", "arrived", "offloaded", "on_way_back", "back_in_yard"]);
    expect(s.every((x) => x.source === "gps")).toBe(true);
    expect(s[3].note).toBe("GPS: left the client");
    expect(s[2].site_name).toBe("2B MAVUNO GATE");
    expect(Math.abs(new Date(s[2].at).getTime() - new Date(ago(4)).getTime())).toBeLessThan(60e3);
    expect(await jobStatus(j)).toBe("Completed");
    expect((await pool.query(`select finished_how from public.allocation_trucks where id = $1`, [a])).rows[0].finished_how).toBe("yard");
    expect(await gps(a)).toBe(0); // run again: nothing new
  });

  it("a truck passing by the job's site (under 10 minutes) doesn't arrive", async () => {
    const j = await job(today, C.Mavuno, { sites: [G.GATE] });
    const a = await put(j, T.K2B010A, today);
    await visit(T.K2B010A, G.GATE, ago(3), ago(2.9));  // 6 minutes
    expect(await gps(a)).toBe(0);
    expect(await stepOf(a)).toBe("allocated");
  });

  it("a known site that isn't on the job doesn't move the step: shown as 'Stopped at X (not on this job)'", async () => {
    const j = await job(today, C.Mavuno, { sites: [G.GATE] });
    const a = await put(j, T.K2B011A, today);
    await visit(T.K2B011A, G.OTHER, ago(2), null);
    await pool.query(`insert into public.gps_stops (truck_id, started_at, ended_at, minutes, geofence_ids, place) values ($1, $2, $3, 45, '{}', 'Kapsuser Ward')`,
      [T.K2B011A, ago(5), ago(4.25)]);
    expect(await gps(a)).toBe(0);
    const p = await as(dispatcher, async (c) => (await c.query(`select hints, step from public.truck_progress($1, 'mombasa') where line_id = $2`, [today, a])).rows[0]);
    expect(p.step).toBe("allocated");
    expect(p.hints.join(" | ")).toMatch(/^Stopped at 2B APEX COIL \(not on this job\) since \d\d:\d\d \| Stopped 45 min at Kapsuser Ward \(no site\) from \d\d:\d\d$/);
  });

  it("no exact site: the client's site counts only when exactly one was visited; two = 'check', never guessed", async () => {
    const j1 = await job(today, C.KTDA);
    const one = await put(j1, T.K2B012A, today);
    await visit(T.K2B012A, G.SITE2, ago(3), ago(1));
    expect(await gps(one)).toBe(3);
    expect(await stepOf(one)).toBe("on_way_back");

    const j2 = await job(today, C.KTDA);
    const two = await put(j2, T.K2B013A, today);
    await visit(T.K2B013A, G.SITE2, ago(5), ago(4));
    await visit(T.K2B013A, G.GATE, ago(3), ago(2));     // shared compound (Mavuno + KTDA)
    expect(await gps(two)).toBe(0);
    const p = await as(dispatcher, async (c) => (await c.query(`select hints from public.truck_progress($1, 'mombasa') where line_id = $2`, [today, two])).rows[0]);
    expect(p.hints[0]).toBe("Check: visited 2 of the client's sites (2B KTDA SITE TWO, 2B MAVUNO GATE). Pick the exact site.");
  });

  it("GPS never overrides a person: nothing before their last step, and never backwards", async () => {
    const j = await job(today, C.Mavuno, { sites: [G.GATE] });
    const a = await put(j, T.K2B014A, today);
    await pool.query(`select app.put_step($1, 'offloaded', $2, 'staff')`, [a, ago(1)]);
    await visit(T.K2B014A, G.GATE, ago(4), ago(2));   // arrival and leaving before the person's step
    await visit(T.K2B014A, G.LOAD, ago(0.8), ago(0.5)); // loading site after: not a forward step
    expect(await gps(a)).toBe(0);
    expect(await stepOf(a)).toBe("offloaded");
  });

  it("queue time and time inside are shown apart; staff taps give the time when there's no GPS", async () => {
    const j = await job(today, C.Mavuno, { sites: [G.GATE] });
    const a = await put(j, T.K2B015A, today);
    await visit(T.K2B015A, G.QUEUE, ago(7), ago(5));
    await visit(T.K2B015A, G.GATE, ago(5), ago(1));
    await gps(a);
    const p = await as(dispatcher, async (c) => (await c.query(`select queue_hours, inside_hours, site_time_source, site_name from public.truck_progress($1, 'mombasa') where line_id = $2`, [today, a])).rows[0]);
    expect(p).toEqual({ queue_hours: "2.0", inside_hours: "4.0", site_time_source: "gps", site_name: "2B MAVUNO GATE" });

    const j2 = await job(today, C.Apex); // a truck with no GPS: staff taps
    const b = await put(j2, T.K2B016A, today);
    await pool.query(`select app.put_step($1, 'arrived', $2, 'staff')`, [b, ago(5)]);
    await pool.query(`select app.put_step($1, 'offloaded', $2, 'staff')`, [b, ago(2)]);
    expect(await gps(b)).toBe(0);
    const q = await as(dispatcher, async (c) => (await c.query(`select inside_hours, site_time_source from public.truck_progress($1, 'mombasa') where line_id = $2`, [today, b])).rows[0]);
    expect(q).toEqual({ inside_hours: "3.0", site_time_source: "staff" });
  });

  it("shunting jobs and cancelled jobs are not tracked by GPS", async () => {
    const sj = await job(today, C.Mavuno, { type: shunting, from: P["2B Port"] });
    const cj = await job(today, C.Mavuno, { status: "Cancelled", from: P["2B Port"] });
    const s = await put(sj, T.K2B017A, today);
    const c = await put(cj, T.K2B018A, today);
    await visit(T.K2B017A, G.LOAD, ago(3), ago(2));
    await visit(T.K2B018A, G.LOAD, ago(3), ago(2));
    const c2 = await pool.connect();
    try {
      await c2.query("begin");
      await c2.query("set local role service_role");
      const r = (await c2.query(`select public.apply_gps_steps() r`)).rows[0].r;
      expect(r.ok).toBe(true);
      expect((await c2.query(`select count(*)::int n from public.truck_steps where line_id = any($1)`, [[s, c]])).rows[0].n).toBe(0);
    } finally {
      await c2.query("rollback");
      c2.release();
    }
  });

  it("GPS changes are not in the audit log; a person's steps are", async () => {
    const j = await job(today, C.Mavuno, { from: P["2B Port"], status: "Allocated" });
    const a = await put(j, T.K2B019A, today);
    await visit(T.K2B019A, G.LOAD, ago(3), ago(2));
    const c2 = await pool.connect();
    try {
      await c2.query("begin");
      const before = (await c2.query(`select count(*)::int n from public.audit_log`)).rows[0].n;
      await c2.query("set local role service_role");
      await c2.query(`select public.apply_gps_steps()`);
      await c2.query("reset role");
      expect(await stepOf(a, c2 as unknown as PoolClient)).toBe("on_way");
      expect((await c2.query(`select count(*)::int n from public.audit_log`)).rows[0].n).toBe(before);
    } finally {
      await c2.query("rollback");
      c2.release();
    }
    const c3 = await pool.connect();
    try {
      await c3.query("begin");
      await c3.query("set local role authenticated");
      await c3.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: dispatcher, role: "authenticated" })]);
      await c3.query(`select public.set_truck_step($1, 'loading')`, [a]);
      await c3.query("reset role");
      const n = (await c3.query(`select table_name, user_id from public.audit_log
                                  where (row_id in (select id::text from public.truck_steps where line_id = $1) or row_id = $1::text) and user_id is not null
                                  order by table_name desc`, [a])).rows;
      expect(n).toEqual([{ table_name: "truck_steps", user_id: dispatcher }, { table_name: "allocation_trucks", user_id: dispatcher }]);
    } finally {
      await c3.query("rollback");
      c3.release();
    }
  });
});

describe("trips over midnight and several days; still out", () => {
  it("arrived before midnight, left after: the truck is still out the next days, on its own job", async () => {
    const j = await job(twoAgo, C.Mavuno, { sites: [G.NAKURU], to: P["2B Athi River"] });
    const a = await put(j, T.K2B020A, twoAgo);
    await pool.query(`select app.put_step($1, 'on_way', $2, 'staff')`, [a, at(twoAgo, 8)]);
    await visit(T.K2B020A, G.NAKURU, at(twoAgo, 23.8), at(twoAgo, 26.5)); // 23:48 → 02:30 next day
    expect(await gps(a)).toBe(3);
    const s = await steps(a);
    expect(s.map((x) => x.step)).toEqual(["on_way", "arrived", "offloaded", "on_way_back"]);
    const p = await as(dispatcher, async (c) => (await c.query(`select * from public.truck_progress($1, 'mombasa') where line_id = $2`, [today, a])).rows[0]);
    expect(p).toMatchObject({ still_out: true, step: "on_way_back", line_date: new Date(`${twoAgo}T00:00:00`), client: "2B Mavuno" });
    expect(Number(p.inside_hours)).toBeCloseTo(2.7, 1);
  });

  it("putting a still-out truck on a new allocation asks: back in yard, or move it to this job", async () => {
    const j = await job(yesterday, C.Mavuno, { to: P["2B Athi River"] });
    const old = await put(j, T.K2B021A, yesterday);
    await pool.query(`select app.put_step($1, 'arrived', $2, 'staff')`, [old, at(yesterday, 15)]);
    const payload = (still?: object) => JSON.stringify({
      date: today, base_id: "mombasa", confirm_moves: [], reasons: {}, still_out: still,
      jobs: [{ job_type_id: transport, client_id: C.Mavuno, to_place_id: P["2B Athi River"], trucks: [{ truck_id: T.K2B021A }] }],
    });
    await as(dispatcher, async (c) => {
      const ask = (await c.query(`select public.save_allocation_plan($1) r`, [payload()])).rows[0].r;
      expect(ask.ok).toBe(false);
      expect(ask.still_out).toHaveLength(1);
      expect(ask.still_out[0]).toMatchObject({ line_id: old, plate: "K2B021A", step: "arrived", client: "2B Mavuno" });
      expect(ask.errors[0].message).toMatch(/^K2B021A is still out from \d\d\/\d\d \(Arrived\)\. Back in yard, or move it to this job\?$/);

      // move: the same client and To place = the same work, so the new line carries on at Arrived
      const ok = (await c.query(`select public.save_allocation_plan($1) r`, [payload({ [old]: "move" })])).rows[0].r;
      expect(ok).toMatchObject({ ok: true });
      const o = (await c.query(`select finished_how, moved_to_line from public.allocation_trucks where id = $1`, [old])).rows[0];
      expect(o.finished_how).toBe("moved");
      expect(await stepOf(o.moved_to_line, c)).toBe("arrived");
      expect((await c.query(`select kind, note from public.truck_steps where line_id = $1 and kind = 'carried'`, [o.moved_to_line])).rows[0].note).toMatch(/^Carried on from \d\d\/\d\d \(Arrived\)$/);
      expect((await c.query(`select public.set_truck_step($1, 'offloaded') r`, [old])).rows[0].r.error).toBe("This truck moved to a later job. Change it there.");
    });
    await as(dispatcher, async (c) => {
      const ok = (await c.query(`select public.save_allocation_plan($1) r`, [payload({ [old]: "yard" })])).rows[0].r;
      expect(ok.ok).toBe(true);
      const o = (await c.query(`select finished_how from public.allocation_trucks where id = $1`, [old])).rows[0];
      expect(o.finished_how).toBe("yard");
      const p = (await c.query(`select * from public.truck_progress($1, 'mombasa') where line_id = $2`, [today, old])).rows;
      expect(p).toHaveLength(0); // no longer still out
    });
  });

  it("a truck added to a job that has moved on starts at Allocated, and the job follows it", async () => {
    const j = await job(today, C.Apex, { status: "Loading" });
    const a = await put(j, T.K2B022A, today);
    await pool.query(`update public.allocation_trucks set truck_status_id = (select id from public.statuses where step = 'loading') where id = $1`, [a]);
    await pool.query(`update public.allocation_jobs set created_at = now() - interval '1 hour' where id = $1`, [j]);
    await as(dispatcher, async (c) => {
      const r = (await c.query(`select public.save_allocation_plan($1) r`, [JSON.stringify({
        date: today, base_id: "mombasa", confirm_moves: [], reasons: {},
        jobs: [{ id: j, job_type_id: transport, client_id: C.Apex, status_id: await statusId("Loading"),
                 trucks: [{ id: a, truck_id: T.K2B022A, status_id: await statusId("Loading") }, { truck_id: T.K2B023A }] }],
      })])).rows[0].r;
      expect(r).toMatchObject({ ok: true });
      const lines = (await c.query(`select k.plate, app.line_step(a.id) step from public.allocation_trucks a join public.trucks k on k.id = a.truck_id
                                    where a.job_id = $1 and a.status = 'active' order by k.plate`, [j])).rows;
      expect(lines).toEqual([{ plate: "K2B022A", step: "loading" }, { plate: "K2B023A", step: "allocated" }]);
      expect((await c.query(`select s.name from public.allocation_jobs j join public.statuses s on s.id = j.status_id where j.id = $1`, [j])).rows[0].name).toBe("Allocated");
    });
  });

  it("not still out: a truck that never left, a cancelled job, and anything before tracking started", async () => {
    const j = await job(yesterday, C.Apex);
    const a = await put(j, T.K2B002A, yesterday);                  // still Allocated
    const cj = await job(yesterday, C.Apex, { status: "Cancelled" });
    const b = await put(cj, T.K2B003A, yesterday);
    await pool.query(`select app.put_step($1, 'on_way', now() - interval '20 hours', 'staff')`, [b]).catch(() => {});
    const before = await job(await day(-12), C.Apex);
    const c0 = await put(before, T.K2B004A, await day(-12));
    await pool.query(`update public.allocation_trucks set truck_status_id = (select id from public.statuses where step = 'on_way') where id = $1`, [c0]);
    const rows = await as(dispatcher, async (c) => (await c.query(`select line_id from public.truck_progress($1, 'mombasa') where still_out`, [today])).rows.map((r) => r.line_id));
    expect(rows).not.toContain(a);
    expect(rows).not.toContain(b);
    expect(rows).not.toContain(c0);
  });
});
