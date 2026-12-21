import { beforeAll, describe, expect, it } from "vitest";
import type { PoolClient } from "pg";
import { addTruck, as, createUser, day, idOf } from "./helpers";

// Trips still on the road: count 0 where entered, carried to later shifts, count where they arrive.

let disp: string, clerk: string, other: string;
let yesterday: string, today: string;
const T: Record<string, string> = {};
let shunting: string;

const claims = (c: PoolClient, id: string) =>
  c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: id, role: "authenticated" })]);
const rpc = async (c: PoolClient, sql: string, params: unknown[] = []) => (await c.query(`select ${sql} r`, params)).rows[0].r;
const save = (c: PoolClient, date: string, shift: string, plate: string, lines: unknown[]) =>
  rpc(c, `public.save_trip_lines($1)`, [
    JSON.stringify({ date, base_id: "naivasha", shift, truck_id: T[plate], lines, confirm_containers: [] }),
  ]);
const sums = async (c: PoolClient, date: string, shift: string) =>
  (
    await c.query(
      `select coalesce(sum(trips), 0)::int trips, sum(weight_t)::float weight from public.trip_lines
        where date = $1 and shift = $2 and base_id = 'naivasha' and truck_id = any ($3)`,
      [date, shift, Object.values(T)],
    )
  ).rows[0];

async function allocate(c: PoolClient, date: string) {
  const r = await rpc(c, `public.save_allocation_plan($1)`, [
    JSON.stringify({
      date,
      base_id: "naivasha",
      jobs: [{ job_type_id: shunting, trucks: [{ truck_id: T.KRD301A }, { truck_id: T.KRD302A }] }],
      confirm_moves: [],
    }),
  ]);
  expect(r.ok).toBe(true);
}

beforeAll(async () => {
  disp = await createUser("dispatcher", "naivasha", "Road Disp");
  clerk = await createUser("clerk", "naivasha", "Road Clerk");
  other = await createUser("clerk", "mombasa", "Road Other");
  yesterday = await day(-1);
  today = await day(0);
  for (const p of ["KRD301A", "KRD302A"]) T[p] = await addTruck(p, "naivasha");
  shunting = await idOf("job_types", "Container Shunting");
});

describe("a trip still on the road", () => {
  it("counts 0 where it was entered, and needs trips", async () => {
    await as(clerk, async (c) => {
      const bad = await save(c, yesterday, "1st", "KRD301A", [{ trips: 0, on_road: true }]);
      expect(bad.errors[0]).toMatchObject({ field: "trips", message: "A trip on the road: enter its trips (at least 1)." });
      const r = await save(c, yesterday, "1st", "KRD301A", [{ trips: 2, weight_t: 30, dn_or_gate_pass: "RD-1", on_road: true }]);
      expect(r).toMatchObject({ ok: true, trips: 0 });
      expect(await sums(c, yesterday, "1st")).toEqual({ trips: 0, weight: null });
      const { rows } = await c.query(`select on_road, road_trips, road_weight_t::float w, started_date::text d, started_shift from public.trip_lines where id = $1`, [r.line_ids[0]]);
      expect(rows[0]).toEqual({ on_road: true, road_trips: 2, w: 30, d: yesterday, started_shift: "1st" });
    });
  });

  it("is listed for the base on every later shift until it arrives", async () => {
    await as(clerk, async (c) => {
      await save(c, yesterday, "1st", "KRD301A", [{ trips: 2, dn_or_gate_pass: "RD-2", on_road: true }]);
      const road = (await c.query(`select plate, trips, started_shift from public.road_trips('naivasha') where plate = 'KRD301A'`)).rows;
      expect(road).toEqual([{ plate: "KRD301A", trips: 2, started_shift: "1st" }]);
    });
  });

  it("counts as reported, so the shift closes without NIL, also on the next shifts", async () => {
    await as(disp, async (c) => {
      await allocate(c, yesterday);
      await claims(c, clerk);
      await save(c, yesterday, "1st", "KRD301A", [{ trips: 1, on_road: true }]);
      await save(c, yesterday, "1st", "KRD302A", [{ trips: 3 }]);
      expect((await rpc(c, `public.close_shift($1, 'naivasha', '1st')`, [yesterday])).ok).toBe(true);
      // 2nd shift: KRD301A still on the road -> reported; KRD302A must report
      const r = await rpc(c, `public.close_shift($1, 'naivasha', '2nd')`, [yesterday]);
      expect(r.missing).toEqual(["KRD302A"]);
    });
  });

  it("Arrived moves it into the shift it arrived in, where it counts", async () => {
    await as(disp, async (c) => {
      await allocate(c, yesterday);
      await claims(c, clerk);
      const s = await save(c, yesterday, "1st", "KRD301A", [{ trips: 2, units: 2, unit_type: "containers", weight_t: 28, on_road: true }]);
      await save(c, yesterday, "1st", "KRD302A", [{ trips: 1 }]);
      expect((await rpc(c, `public.close_shift($1, 'naivasha', '1st')`, [yesterday])).ok).toBe(true);
      const id = s.line_ids[0];
      expect(await rpc(c, `public.mark_trip_arrived($1, $2, 'naivasha', '1st')`, [id, today])).toEqual({ ok: true, moved: true });
      expect(await sums(c, today, "1st")).toEqual({ trips: 2, weight: 28 });
      const { rows } = await c.query(
        `select on_road, date::text d, shift, units::int units, arrived_by_name, started_date::text sd, allocation_truck_id is not null on_alloc
           from public.trip_lines where id = $1`,
        [id],
      );
      expect(rows[0]).toEqual({ on_road: false, d: today, shift: "1st", units: 2, arrived_by_name: "Road Clerk", sd: yesterday, on_alloc: true });
      expect((await c.query(`select 1 from public.road_trips('naivasha') where id = $1`, [id])).rowCount).toBe(0);
      // the shifts it was on the road through stay reported
      expect((await rpc(c, `public.close_shift($1, 'naivasha', '2nd')`, [yesterday])).missing).toEqual(["KRD302A"]);
      // a second tap is refused; it can't go back on the road
      expect((await rpc(c, `public.mark_trip_arrived($1, $2, 'naivasha', '1st')`, [id, today])).error).toMatch(/no longer on the road/);
      const back = await save(c, today, "1st", "KRD301A", [{ id, trips: 2, on_road: true }]);
      expect(back.errors[0]).toMatchObject({ code: "arrived" });
      // edited later in the arrival shift it keeps the allocation it left on
      expect((await save(c, today, "1st", "KRD301A", [{ id, trips: 2, units: 2, unit_type: "containers" }])).ok).toBe(true);
      expect((await c.query(`select allocation_truck_id is not null a from public.trip_lines where id = $1`, [id])).rows[0].a).toBe(true);
    });
  });

  it("arriving in the same shift just counts it there", async () => {
    await as(clerk, async (c) => {
      const s = await save(c, today, "1st", "KRD302A", [{ trips: 4, on_road: true }]);
      expect(await rpc(c, `public.mark_trip_arrived($1, $2, 'naivasha', '1st')`, [s.line_ids[0], today])).toEqual({ ok: true, moved: false });
      expect(await sums(c, today, "1st")).toEqual({ trips: 4, weight: null });
    });
  });

  it("refuses arriving before it left, in a closed shift, or by someone of another base", async () => {
    await as(clerk, async (c) => {
      const s = await save(c, today, "1st", "KRD302A", [{ trips: 1, on_road: true }]);
      const id = s.line_ids[0];
      expect((await rpc(c, `public.mark_trip_arrived($1, $2, 'naivasha', '2nd')`, [id, yesterday])).error).toMatch(/before the shift it left/);
      await claims(c, other);
      expect((await rpc(c, `public.mark_trip_arrived($1, $2, 'naivasha', '1st')`, [id, today])).error).toMatch(/can't enter shift reports/);
      await claims(c, clerk);
      await rpc(c, `public.save_trip_lines($1)`, [
        JSON.stringify({ date: today, base_id: "naivasha", shift: "2nd", truck_id: T.KRD301A, lines: [{ trips: 1 }], confirm_containers: [] }),
      ]);
      expect((await rpc(c, `public.close_shift($1, 'naivasha', '2nd')`, [today])).ok).toBe(true);
      expect((await rpc(c, `public.mark_trip_arrived($1, $2, 'naivasha', '2nd')`, [id, today])).error).toMatch(/closed/);
    });
  });

  it("the dashboard shows the truck as on the road, not as missing a shift report", async () => {
    await as(disp, async (c) => {
      await allocate(c, today);
      await claims(c, clerk);
      await save(c, yesterday, "1st", "KRD301A", [{ trips: 1, on_road: true }]);
      await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: disp, role: "authenticated" })]);
      await c.query(`reset role`);
      await c.query(`update public.profiles set permissions = permissions || '{dashboard}' where id = $1`, [disp]);
      await c.query(`set local role authenticated`);
      const { rows } = await c.query(`select plate, flags from public.fleet_status($1, 'naivasha') where plate in ('KRD301A', 'KRD302A') order by plate`, [today]);
      expect(rows).toEqual([
        { plate: "KRD301A", flags: ["on_road"] },
        { plate: "KRD302A", flags: ["no_shift_report"] },
      ]);
    });
  });
});
