import { beforeAll, describe, expect, it } from "vitest";
import { addTruck, as, asFails, createUser, day, idOf, pool } from "./helpers";

// Phase 5: fleet status flags, trends, and merging duplicate master data.
// Runs on a day 50 days back with its own trucks, so other test files don't interfere.

let admin: string, manager: string, clerk: string;
let D: string, D1: string, D3: string; // the day, the day before, 3 days before
const T: Record<string, string> = {};
let shunting: string, transport: string, cancelled: string, msc: string;

async function job(date: string, typeId: string, statusId: string | null = null, base = "naivasha"): Promise<string> {
  const { rows } = await pool.query(
    `insert into public.allocation_jobs (date, base_id, job_type_id, client_id, status_id) values ($1, $2, $3, $4, $5) returning id`,
    [date, base, typeId, msc, statusId],
  );
  return rows[0].id;
}
async function put(jobId: string, plate: string, extra: { driver?: string; trailer?: string } = {}): Promise<string> {
  const { rows } = await pool.query(
    `insert into public.allocation_trucks (job_id, truck_id, driver_id, trailer_id) values ($1, $2, $3, $4) returning id`,
    [jobId, T[plate], extra.driver ?? null, extra.trailer ?? null],
  );
  return rows[0].id;
}
async function trips(date: string, plate: string, n: number, allocId: string | null = null, shift = "Day") {
  const { rows } = await pool.query(
    `insert into public.shift_reports (date, shift, base_id) values ($1, $2, 'naivasha')
       on conflict (date, shift, base_id) do update set shift = excluded.shift returning id`,
    [date, shift],
  );
  await pool.query(
    `insert into public.trip_lines (shift_report_id, truck_id, allocation_truck_id, trips) values ($1, $2, $3, $4)`,
    [rows[0].id, T[plate], allocId, n],
  );
}
type Row = { plate: string; flags: string[]; trips: number; idle_days: number | null; client: string | null; shifts: string[] };
async function status(user: string, date = D, base: string | null = null): Promise<Record<string, Row>> {
  return as(user, async (c) => {
    const { rows } = await c.query<Row>(`select * from public.fleet_status($1, $2)`, [date, base]);
    return Object.fromEntries(rows.filter((r) => r.plate.startsWith("KZD")).map((r) => [r.plate, r]));
  });
}

beforeAll(async () => {
  admin = await createUser("admin", null, "Dash Admin");
  manager = await createUser("manager", null, "Dash Manager");
  clerk = await createUser("clerk", "naivasha", "Dash Clerk");
  D = await day(-50);
  D1 = await day(-51);
  D3 = await day(-53);
  for (const p of ["KZD101A", "KZD102A", "KZD103A", "KZD104A", "KZD105A", "KZD106A", "KZD107A", "KZD108A", "KZD109A", "KZD110A", "KZD111A"])
    T[p] = await addTruck(p, "naivasha");
  shunting = await idOf("job_types", "Container Shunting");
  transport = await idOf("job_types", "Transport / Delivery");
  cancelled = await idOf("statuses", "Cancelled");
  msc = await idOf("clients", "MSC");

  // KZD101A shunting, no report       -> no_shift_report
  await put(await job(D, shunting), "KZD101A");
  // KZD102A shunting, reported NIL    -> allocated_zero_trips
  await trips(D, "KZD102A", 0, await put(await job(D, shunting), "KZD102A"));
  // KZD103A shunting, 3 trips          -> no flag
  await trips(D, "KZD103A", 3, await put(await job(D, shunting), "KZD103A"), "Night");
  // KZD104A trips, no allocation       -> trips_not_allocated
  await trips(D, "KZD104A", 2);
  // KZD105A worked yesterday only      -> not idle yet
  await trips(D1, "KZD105A", 1);
  // KZD106A last worked 3 days before  -> idle 3 days
  await trips(D3, "KZD106A", 1);
  // KZD107A transport job, no report   -> no flag (shift reports are for shunting)
  await put(await job(D, transport), "KZD107A");
  // KZD108A on a cancelled job         -> counts as not allocated -> idle (never worked)
  await put(await job(D, shunting, cancelled), "KZD108A");
  // GPS km that day (gps_daily): 20 km or more with no allocation -> moving_unallocated
  const km = (plate: string, n: number) =>
    pool.query(`insert into public.gps_daily (truck_id, date, km) values ($1, $2, $3)`, [T[plate], D, n]);
  await km("KZD109A", 45);  // no allocation, 45 km            -> moving_unallocated (not idle)
  await km("KZD110A", 12);  // no allocation, 12 km            -> idle (under 20 km)
  await km("KZD104A", 60);  // trips, no allocation, 60 km     -> trips_not_allocated + moving_unallocated
  await km("KZD103A", 80);  // allocated                       -> no flag
  await km("KZD111A", 300); // on the road, no allocation      -> on_road only
  const { rows: sr } = await pool.query(
    `insert into public.shift_reports (date, shift, base_id) values ($1, 'Day', 'naivasha')
       on conflict (date, shift, base_id) do update set shift = excluded.shift returning id`, [D]);
  await pool.query(
    `insert into public.trip_lines (shift_report_id, truck_id, trips, on_road, road_trips, started_date, started_shift)
       values ($1, $2, 0, true, 1, $3, 'Day')`, [sr[0].id, T.KZD111A, D]);
});

describe("fleet status", () => {
  it("flags each truck", async () => {
    const s = await status(manager);
    expect(s.KZD101A.flags).toEqual(["no_shift_report"]);
    expect(s.KZD102A.flags).toEqual(["allocated_zero_trips"]);
    expect(s.KZD103A.flags).toEqual([]);
    expect(s.KZD103A.trips).toBe(3);
    expect(s.KZD103A.shifts).toEqual(["Night"]);
    expect(s.KZD103A.client).toBe("MSC");
    expect(s.KZD104A.flags).toEqual(["trips_not_allocated", "moving_unallocated"]);
    expect(s.KZD105A.flags).toEqual([]);
    expect(s.KZD106A.flags).toEqual(["idle"]);
    expect(s.KZD106A.idle_days).toBe(3);
    expect(s.KZD107A.flags).toEqual([]);
    expect(s.KZD108A.flags).toEqual(["idle"]);
    expect(s.KZD108A.client).toBeNull();
    expect(s.KZD109A.flags).toEqual(["moving_unallocated"]);
    expect(s.KZD109A.idle_days).toBe(0);
    expect(s.KZD110A.flags).toEqual(["idle"]);
    expect(s.KZD111A.flags).toEqual(["on_road"]);
  });

  it("filters by base (truck's base or the base it worked at)", async () => {
    expect(Object.keys(await status(admin, D, "naivasha"))).toHaveLength(11);
    expect(Object.keys(await status(admin, D, "nairobi"))).toHaveLength(0);
  });

  it("staff can't see the dashboard", async () => {
    expect(await asFails(clerk, `select * from public.fleet_status($1)`, [D])).toMatch(/Dashboard permission/);
    expect(await asFails(clerk, `select public.dashboard_trends($1, $1)`, [D])).toMatch(/Dashboard permission/);
    expect(await asFails(null, `select * from public.fleet_status($1)`, [D])).toMatch(/permission denied/);
  });
});

describe("trends", () => {
  it("adds up trips per day, per truck and per client", async () => {
    const r = await as(manager, async (c) =>
      (await c.query(`select public.dashboard_trends($1, $2, 'naivasha') t`, [D3, D])).rows[0].t,
    );
    expect(r.days.map((d: { date: string }) => d.date)).toEqual([D3, await day(-52), D1, D]);
    const last = r.days[3];
    expect(last.trips).toBeGreaterThanOrEqual(5); // 3 + 2 from our trucks (other files may add Naivasha lines)
    expect(last.allocated).toBeGreaterThanOrEqual(4); // 101, 102, 103, 107 (108 is cancelled but still on the list)
    const plates = Object.fromEntries(r.trucks.map((t: { plate: string; trips: number }) => [t.plate, t.trips]));
    expect(plates.KZD103A).toBe(3);
    expect(plates.KZD104A).toBe(2);
    expect(plates.KZD102A).toBeUndefined();
    const clients = Object.fromEntries(r.clients.map((t: { client: string; trips: number }) => [t.client, t.trips]));
    expect(clients.MSC).toBeGreaterThanOrEqual(3);
    expect(clients["Not on allocation"]).toBeGreaterThanOrEqual(4);
  });

  it("idle per day leaves out trucks that drove 20 km or more", async () => {
    const r = await as(manager, async (c) => (await c.query(`select public.dashboard_trends($1, $1, 'naivasha') t`, [D])).rows[0].t);
    const { rows } = await pool.query(
      `select count(*)::int n from public.trucks k
        where k.active and k.merged_into_id is null and k.base_id = 'naivasha'
          and not exists (select 1 from public.allocation_trucks a where a.truck_id = k.id and a.date = $1 and a.status = 'active')
          and not exists (select 1 from public.trip_lines t where t.truck_id = k.id and t.date = $1 and t.trips > 0)
          and not exists (select 1 from public.gps_daily g where g.truck_id = k.id and g.date = $1 and g.km > 20)`, [D]);
    expect(r.days[0].idle).toBe(rows[0].n);
    // KZD109A (45 km) and KZD111A (300 km) are not idle; KZD110A (12 km) is
    const plates = await pool.query(
      `select k.plate from public.trucks k join public.gps_daily g on g.truck_id = k.id and g.date = $1 where g.km > 20 and k.plate in ('KZD109A','KZD111A')`, [D]);
    expect(plates.rows).toHaveLength(2);
  });

  it("counts changes of plan per day", async () => {
    const j = await job(D1, transport);
    const a = await put(j, "KZD108A");
    await pool.query(`update public.allocation_trucks set status = 'replaced', replaced_at = now() where id = $1`, [a]);
    const r = await as(admin, async (c) => (await c.query(`select public.dashboard_trends($1, $1, 'naivasha') t`, [D1])).rows[0].t);
    expect(r.days[0].replaced).toBeGreaterThanOrEqual(1);
  });

  it("refuses more than 3 months", async () => {
    expect(await asFails(admin, `select public.dashboard_trends($1::date - 100, $1)`, [D])).toMatch(/up to 3 months/);
  });
});

describe("merging duplicates", () => {
  const merge = (user: string, kind: string, from: string, into: string) =>
    as(user, async (c) => (await c.query(`select public.merge_master($1, $2, $3) r`, [kind, from, into])).rows[0].r);

  async function driver(name: string, staff = false): Promise<string> {
    const { rows } = await pool.query(`insert into public.drivers (full_name, added_by_staff) values ($1, $2) returning id`, [name, staff]);
    return rows[0].id;
  }

  it("moves a driver's allocations and usual truck to the kept name (Charles Lenjo -> Charles Lejo)", async () => {
    const right = await driver("Charles Lejo");
    const typo = await driver("Charles Lenjo", true);
    await pool.query(`update public.trucks set usual_driver_id = $1 where id = $2`, [typo, T.KZD105A]);
    // committed for real (merge runs in a rolled-back transaction in `as`, so check inside it)
    const a = await put(await job(await day(-45), transport), "KZD105A", { driver: typo });
    const r = await as(admin, async (c) => {
      const res = (await c.query(`select public.merge_master('driver', $1, $2) r`, [typo, right])).rows[0].r;
      const moved = (await c.query(`select driver_id from public.allocation_trucks where id = $1`, [a])).rows[0].driver_id;
      const usual = (await c.query(`select usual_driver_id from public.trucks where id = $1`, [T.KZD105A])).rows[0].usual_driver_id;
      const dup = (await c.query(`select active, added_by_staff, merged_into_id from public.drivers where id = $1`, [typo])).rows[0];
      return { res, moved, usual, dup };
    });
    expect(r.res).toEqual({ ok: true, moved: 2 });
    expect(r.moved).toBe(right);
    expect(r.usual).toBe(right);
    expect(r.dup).toEqual({ active: false, added_by_staff: false, merged_into_id: right });
  });

  it("won't merge two drivers who are both on the allocation the same day", async () => {
    const a = await driver("Peter Mwangi");
    const b = await driver("Peter Mwangy");
    const d = await day(-44);
    await put(await job(d, transport), "KZD101A", { driver: a });
    await put(await job(d, transport), "KZD102A", { driver: b });
    const r = await merge(admin, "driver", b, a);
    expect(r.ok).toBe(false);
    expect(r.error).toBe(`Both are on the allocation on ${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}. Fix those days first, then merge.`);
  });

  it("merges trucks: allocations and trip lines move", async () => {
    const dup = await addTruck("KZD199A", "naivasha");
    const t = Object.assign(T, { KZD199A: dup });
    await trips(await day(-43), "KZD199A", 2);
    const r = await as(admin, async (c) => {
      const res = (await c.query(`select public.merge_master('truck', $1, $2) r`, [dup, t.KZD106A])).rows[0].r;
      const left = (await c.query(`select count(*)::int n from public.trip_lines where truck_id = $1`, [dup])).rows[0].n;
      return { res, left };
    });
    expect(r.res.ok).toBe(true);
    expect(r.res.moved).toBe(1);
    expect(r.left).toBe(0);
  });

  it("merges clients and places on jobs", async () => {
    const { rows } = await pool.query(`insert into public.clients (name, added_by_staff) values ('M.S.C', true) returning id`);
    const j = await pool.query(`insert into public.allocation_jobs (date, base_id, client_id) values ($1, 'naivasha', $2) returning id`, [
      await day(-42),
      rows[0].id,
    ]);
    const r = await as(admin, async (c) => {
      const res = (await c.query(`select public.merge_master('client', $1, $2) r`, [rows[0].id, msc])).rows[0].r;
      const now = (await c.query(`select client_id from public.allocation_jobs where id = $1`, [j.rows[0].id])).rows[0].client_id;
      return { res, now };
    });
    expect(r.res).toEqual({ ok: true, moved: 1 });
    expect(r.now).toBe(msc);
  });

  it("only admins merge; nonsense is refused", async () => {
    const a = await driver("Ann One");
    const b = await driver("Ann Onee");
    expect((await merge(manager, "driver", b, a)).error).toBe("You don't have the Master data permission.");
    expect((await merge(clerk, "driver", b, a)).error).toBe("You don't have the Master data permission.");
    expect((await merge(admin, "base", b, a)).error).toBe("Unknown list.");
    expect((await merge(admin, "driver", a, a)).error).toBe("Choose two different values.");
    expect(await asFails(null, `select public.merge_master('driver', $1, $2)`, [b, a])).toMatch(/permission denied/);
  });
});
