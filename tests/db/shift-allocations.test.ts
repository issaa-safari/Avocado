import { beforeAll, describe, expect, it } from "vitest";
import type { PoolClient } from "pg";
import { addTruck, as, createUser, day, idOf } from "./helpers";

// Allocations per shift (Mombasa; tests use Naivasha as a shift base): allocation -> shift report ->
// allocation -> shift report, or one allocation for the whole day.

// An admin works on a date of its own (other test files leave Naivasha jobs on recent days).
let disp: string, nboDisp: string, clerk: string;
let date: string;
const T: Record<string, string> = {};
let shunting: string;

const claims = (c: PoolClient, id: string) =>
  c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: id, role: "authenticated" })]);
const rpc = async (c: PoolClient, sql: string, params: unknown[]) => (await c.query(`select ${sql} r`, params)).rows[0].r;

const allocate = (c: PoolClient, slot: string | undefined, plates: string[], base = "naivasha", confirm: string[] = []) =>
  rpc(c, `public.save_allocation_plan($1)`, [
    JSON.stringify({
      date,
      base_id: base,
      ...(slot ? { slot } : {}),
      jobs: [{ job_type_id: shunting, trucks: plates.map((p) => ({ truck_id: T[p] })) }],
      confirm_moves: confirm.map((p) => T[p]),
    }),
  ]);
const report = (c: PoolClient, shift: string, plate: string, trips = 2) =>
  rpc(c, `public.save_trip_lines($1)`, [
    JSON.stringify({ date, base_id: "naivasha", shift, truck_id: T[plate], lines: [{ trips }], confirm_containers: [] }),
  ]);
const effective = async (c: PoolClient, shift: string) =>
  (await c.query(`select app.effective_slot($1, 'naivasha', $2) s`, [date, shift])).rows[0].s;
const linkedSlot = async (c: PoolClient, shift: string, plate: string) =>
  (
    await c.query(
      `select a.slot from public.trip_lines t left join public.allocation_trucks a on a.id = t.allocation_truck_id
        where t.date = $1 and t.base_id = 'naivasha' and t.shift = $2 and t.truck_id = $3`,
      [date, shift, T[plate]],
    )
  ).rows[0]?.slot ?? null;

beforeAll(async () => {
  disp = await createUser("admin", null, "Slot Admin");
  nboDisp = await createUser("admin", null, "Slot Admin 2");
  clerk = disp;
  date = await day(-61); // every shift has happened
  for (const p of ["KSA301A", "KSA302A", "KSA303A", "KSA304A"]) T[p] = await addTruck(p, "naivasha");
  shunting = await idOf("job_types", "Container Shunting");
});

describe("allocating per shift", () => {
  it("the same truck can be on the 1st and the 2nd shift's lists, but only once per shift", async () => {
    await as(disp, async (c) => {
      expect((await allocate(c, "1st", ["KSA301A", "KSA302A"])).ok).toBe(true);
      expect((await allocate(c, "2nd", ["KSA301A", "KSA303A"])).ok).toBe(true);
      const { rows } = await c.query(
        `select slot, count(*)::int n from public.allocation_trucks where date = $1 and base_id = 'naivasha' and status = 'active' group by slot order by slot`,
        [date],
      );
      expect(rows).toEqual([
        { slot: "1st", n: 2 },
        { slot: "2nd", n: 2 },
      ]);
      const saves = await c.query(`select slot from public.allocation_saves where date = $1 and base_id = 'naivasha' order by slot`, [date]);
      expect(saves.rows.map((r) => r.slot)).toEqual(["1st", "2nd"]);
    });
  });

  it("a truck on another base's list that day is a change of plan, whatever the shift", async () => {
    await as(nboDisp, async (c) => {
      expect((await allocate(c, undefined, ["KSA304A"], "nairobi")).ok).toBe(true);
      await claims(c, disp);
      const r = await allocate(c, "2nd", ["KSA304A"]);
      expect(r.errors[0]).toMatchObject({ code: "truck_busy", can_move: true });
      expect(r.errors[0].message).toMatch(/\(Nairobi\)\. Move it\?$/);
      expect((await allocate(c, "2nd", ["KSA304A"], "naivasha", ["KSA304A"])).ok).toBe(true);
    });
  });

  it("the database refuses the same truck at two bases on one day", async () => {
    await as(disp, async (c) => {
      expect((await allocate(c, "1st", ["KSA301A"])).ok).toBe(true);
      await c.query(`insert into public.allocation_jobs (date, base_id) values ($1, 'nairobi')`, [date]);
      await expect(
        c.query(
          `insert into public.allocation_trucks (job_id, truck_id)
           select id, $2 from public.allocation_jobs where date = $1 and base_id = 'nairobi'`,
          [date, T.KSA301A],
        ),
      ).rejects.toThrow(/another base/);
    });
  });

  it("shift allocations only at bases with shifts (Mombasa)", async () => {
    await as(nboDisp, async (c) => {
      const r = await allocate(c, "1st", ["KSA304A"], "nairobi");
      expect(r.errors[0]).toMatchObject({ code: "no_shifts" });
    });
  });

  it("changing the 2nd shift's list needs no reason the first time, even after the 1st shift was saved", async () => {
    await as(disp, async (c) => {
      expect((await allocate(c, "1st", ["KSA301A", "KSA302A"])).ok).toBe(true);
      // the 2nd shift starts empty: KSA302A not being on it is not "taken off"
      expect((await allocate(c, "2nd", ["KSA301A"])).ok).toBe(true);
      const { rows } = await c.query(`select count(*)::int n from public.allocation_changes where date = $1 and base_id = 'naivasha'`, [date]);
      expect(rows[0].n).toBe(0);
    });
  });
});

describe("which allocation a shift report works to", () => {
  it("the shift's own allocation, else the whole day's, else the latest earlier shift's", async () => {
    await as(disp, async (c) => {
      expect(await effective(c, "2nd")).toBe("day");
      expect((await allocate(c, "1st", ["KSA301A"])).ok).toBe(true);
      expect(await effective(c, "1st")).toBe("1st");
      expect(await effective(c, "2nd")).toBe("1st");
      expect(await effective(c, "3rd")).toBe("1st");
      expect((await allocate(c, undefined, ["KSA302A"])).ok).toBe(true);
      expect(await effective(c, "2nd")).toBe("day");
      expect((await allocate(c, "3rd", ["KSA303A"])).ok).toBe(true);
      expect(await effective(c, "3rd")).toBe("3rd");
      expect(await effective(c, "1st")).toBe("1st");
    });
  });

  it("trip lines link to the shift's allocation; Close shift waits only for its trucks", async () => {
    await as(disp, async (c) => {
      await allocate(c, "1st", ["KSA301A", "KSA302A"]);
      await allocate(c, "2nd", ["KSA303A"]);
      await claims(c, clerk);
      expect((await report(c, "1st", "KSA301A")).ok).toBe(true);
      expect(await linkedSlot(c, "1st", "KSA301A")).toBe("1st");
      // KSA301A isn't on the 2nd shift's list
      const r = await report(c, "2nd", "KSA301A");
      expect(r.on_allocation).toBe(false);
      expect(await rpc(c, `public.close_shift($1, 'naivasha', '2nd')`, [date])).toMatchObject({ ok: false, missing: ["KSA303A"] });
      expect(await rpc(c, `public.close_shift($1, 'naivasha', '1st')`, [date])).toMatchObject({ ok: false, missing: ["KSA302A"] });
    });
  });

  it("a shift allocation saved after its trips were reported takes those trips over", async () => {
    await as(disp, async (c) => {
      await allocate(c, "1st", ["KSA301A", "KSA302A"]);
      await claims(c, clerk);
      await report(c, "2nd", "KSA301A"); // works to the 1st shift's list for now
      await report(c, "2nd", "KSA303A"); // not on any list
      expect(await linkedSlot(c, "2nd", "KSA301A")).toBe("1st");
      await claims(c, disp);
      expect((await allocate(c, "2nd", ["KSA303A"])).ok).toBe(true);
      expect(await linkedSlot(c, "2nd", "KSA303A")).toBe("2nd");
      expect(await linkedSlot(c, "2nd", "KSA301A")).toBe(null); // not on the 2nd shift's list
      expect(await linkedSlot(c, "1st", "KSA301A")).toBe(null); // nothing reported in the 1st
    });
  });

  it("Add to allocation links only trips of the shifts that job's allocation stands for", async () => {
    await as(disp, async (c) => {
      await allocate(c, "1st", ["KSA301A"]);
      await allocate(c, "2nd", ["KSA302A"]);
      await claims(c, clerk);
      await report(c, "1st", "KSA303A");
      await report(c, "2nd", "KSA303A");
      await claims(c, disp);
      const job = (
        await c.query(`select id from public.allocation_jobs where date = $1 and base_id = 'naivasha' and slot = '2nd'`, [date])
      ).rows[0].id;
      const r = await rpc(c, `public.add_truck_to_job($1, $2)`, [job, T.KSA303A]);
      expect(r).toMatchObject({ ok: true, linked: 1 });
      expect(await linkedSlot(c, "2nd", "KSA303A")).toBe("2nd");
      expect(await linkedSlot(c, "1st", "KSA303A")).toBe(null);
    });
  });
});
