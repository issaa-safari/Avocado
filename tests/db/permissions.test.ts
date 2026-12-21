import { beforeAll, describe, expect, it } from "vitest";
import type { PoolClient } from "pg";
import { addTruck, as, asFails, createUser, day, idOf, pool } from "./helpers";

// Per-user permissions (tick boxes) and bases instead of fixed roles.

let today: string, lastWeek: string;
let truckA: string, truckB: string, truckC: string;
let shunting: string;

/** A user with exactly these permissions and bases. */
async function custom(name: string, permissions: string[], bases: string[] = [], allBases = false): Promise<string> {
  const id = await createUser("clerk", null, name, { withProfile: false });
  await pool.query(
    `insert into public.profiles (id, full_name, role, permissions, bases, all_bases) values ($1, $2, null, $3, $4, $5)`,
    [id, name, permissions, bases, allBases],
  );
  return id;
}
const rpc = async (c: PoolClient, sql: string, params: unknown[]) => (await c.query(`select ${sql} r`, params)).rows[0].r;
const allocate = (c: PoolClient, base: string, date: string, truck: string) =>
  rpc(c, `public.save_allocation_plan($1)`, [
    JSON.stringify({ date, base_id: base, jobs: [{ job_type_id: shunting, trucks: [{ truck_id: truck }] }], confirm_moves: [] }),
  ]);
const report = (c: PoolClient, base: string, date: string, truck: string) =>
  rpc(c, `public.save_trip_lines($1)`, [
    JSON.stringify({ date, base_id: base, shift: "1st", truck_id: truck, lines: [{ trips: 2 }], confirm_containers: [] }),
  ]);

beforeAll(async () => {
  today = await day(0);
  lastWeek = await day(-7);
  truckA = await addTruck("KPM101A", "mombasa");
  truckB = await addTruck("KPM102A", "naivasha");
  truckC = await addTruck("KPM103A", "nairobi");
  shunting = await idOf("job_types", "Container Shunting");
});

describe("presets", () => {
  it("a profile created with a role gets that role's permissions and bases", async () => {
    const d = await createUser("dispatcher", "naivasha", "Preset Disp");
    const m = await createUser("manager", null, "Preset Mgr");
    const { rows } = await pool.query(
      `select id, permissions, bases, all_bases, base_id from public.profiles where id = any($1) order by full_name`,
      [[d, m]],
    );
    expect(rows[0]).toMatchObject({
      permissions: ["allocation.edit", "allocation.view", "reports", "shift.close", "shift.enter", "shift.reopen"],
      bases: ["naivasha"],
      all_bases: false,
      base_id: "naivasha",
    });
    expect(rows[1]).toMatchObject({ permissions: ["allocation.view", "dashboard", "history", "reports"], all_bases: true });
  });

  it("unknown permissions and bases are refused", async () => {
    await expect(custom("Bad Perm", ["fly"])).rejects.toThrow(/permissions_known/);
    await expect(custom("Bad Base", ["shift.enter"], ["kisumu"])).rejects.toThrow(/Unknown base/);
  });
});

describe("what each box allows", () => {
  it("Allocation view only: can't save an allocation", async () => {
    const u = await custom("View Only", ["allocation.view"], ["naivasha"]);
    await as(u, async (c) => {
      expect((await allocate(c, "naivasha", today, truckB)).errors[0].code).toBe("forbidden");
    });
  });

  it("two bases: allocates for both, not for a third", async () => {
    const u = await custom("Two Bases", ["allocation.edit"], ["mombasa", "naivasha"]);
    await as(u, async (c) => {
      expect((await allocate(c, "mombasa", today, truckA)).ok).toBe(true);
      expect((await allocate(c, "naivasha", today, truckB)).ok).toBe(true);
      expect((await allocate(c, "nairobi", today, truckC)).errors[0].code).toBe("forbidden");
    });
  });

  it("Any date: works on last week; without it, refused", async () => {
    const without = await custom("Recent Only", ["allocation.edit"], ["naivasha"]);
    const withIt = await custom("Any Date", ["allocation.edit", "any_date"], ["naivasha"]);
    const seen = (c: PoolClient) => c.query(`select count(*)::int n from public.allocation_jobs where date = $1`, [lastWeek]);
    await as(without, async (c) => {
      expect((await allocate(c, "naivasha", lastWeek, truckB)).errors[0].code).toBe("forbidden");
      expect((await seen(c)).rows[0].n).toBe(0); // reading last week needs it too
    });
    await as(withIt, async (c) => {
      expect((await allocate(c, "naivasha", lastWeek, truckB)).ok).toBe(true);
      expect((await seen(c)).rows[0].n).toBeGreaterThan(0);
    });
  });

  it("Shift report: enter trips without Close can't close; Close without Reopen can't reopen", async () => {
    const enter = await custom("Enter Only", ["shift.enter"], ["naivasha"]);
    const closer = await custom("Closer", ["shift.enter", "shift.close"], ["naivasha"]);
    await as(enter, async (c) => {
      expect((await report(c, "naivasha", today, truckB)).ok).toBe(true);
      expect((await rpc(c, `public.close_shift($1, 'naivasha', '1st')`, [today])).error).toMatch(/can't close/);
    });
    await as(closer, async (c) => {
      expect((await rpc(c, `public.close_shift($1, 'naivasha', '1st')`, [today])).ok).toBe(true);
      expect((await rpc(c, `public.reopen_shift($1, 'naivasha', '1st', 'check')`, [today])).error).toMatch(/permission to reopen/);
    });
  });

  it("Master data without Users: edits and merges lists; its additions aren't marked for checking", async () => {
    const u = await custom("Lists", ["master_data"]);
    await as(u, async (c) => {
      const { rows } = await c.query(`insert into public.places (name) values ('PERM TEST YARD') returning added_by_staff`);
      expect(rows[0].added_by_staff).toBe(false);
      await c.query(`update public.trucks set active = false where id = $1`, [truckC]);
      // ... but can't manage users
      expect((await c.query(`update public.profiles set full_name = 'x' where id <> $1`, [u])).rowCount).toBe(0);
    });
  });

  it("Users without Master data can't edit trucks", async () => {
    const u = await custom("Users Only", ["users"], [], true);
    await as(u, async (c) => {
      expect((await c.query(`update public.trucks set active = false where id = $1`, [truckC])).rowCount).toBe(0);
    });
  });

  it("Dashboard needs the Dashboard box; Reports needs Reports and the base", async () => {
    const noDash = await custom("No Dash", ["history"], [], true);
    expect(await asFails(noDash, `select * from public.fleet_status($1)`, [today])).toMatch(/Dashboard permission/);
    const rep = await custom("Reporter", ["reports"], ["naivasha"]);
    await as(rep, async (c) => {
      await c.query(`insert into public.reports (kind, date, base_id) values ('allocation', $1, 'naivasha')`, [today]);
    });
    expect(
      await asFails(rep, `insert into public.reports (kind, date, base_id) values ('allocation', $1, 'mombasa')`, [today]),
    ).toMatch(/row-level security/);
    const noRep = await custom("No Reports", ["shift.enter"], ["naivasha"]);
    expect(
      await asFails(noRep, `insert into public.reports (kind, date, base_id) values ('allocation', $1, 'naivasha')`, [today]),
    ).toMatch(/row-level security/);
  });

  it("everyone still sees today's work of every base (shared fleet)", async () => {
    const u = await custom("Sees All Today", ["shift.enter"], ["naivasha"]);
    const admin = await createUser("admin", null, "Perm Admin");
    await as(admin, async (c) => {
      await allocate(c, "nairobi", today, truckC);
      await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: u, role: "authenticated" })]);
      expect((await c.query(`select count(*)::int n from public.allocation_trucks where base_id = 'nairobi' and date = $1`, [today])).rows[0].n).toBeGreaterThan(0);
    });
  });
});
