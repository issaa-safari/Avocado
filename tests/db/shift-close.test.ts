import { beforeAll, describe, expect, it } from "vitest";
import type { PoolClient } from "pg";
import { addTruck, as, createUser, day, idOf, pool } from "./helpers";

// Phase 5b: Close shift (every allocated truck reported or NIL), reopen with a reason.

let disp: string, clerk: string, otherDisp: string;
let today: string;
const T: Record<string, string> = {};
let shunting: string, transport: string;

const claims = (c: PoolClient, id: string) =>
  c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: id, role: "authenticated" })]);
const rpc = async (c: PoolClient, sql: string, params: unknown[]) => (await c.query(`select ${sql} r`, params)).rows[0].r;
const saveLines = (c: PoolClient, plate: string, lines: unknown[]) =>
  rpc(c, `public.save_trip_lines($1)`, [
    JSON.stringify({ date: today, base_id: "naivasha", shift: "Day", truck_id: T[plate], lines, confirm_containers: [] }),
  ]);

async function allocate(c: PoolClient) {
  const r = await rpc(c, `public.save_allocation_plan($1)`, [
    JSON.stringify({
      date: today,
      base_id: "naivasha",
      jobs: [
        { job_type_id: shunting, trucks: [{ truck_id: T.KCL201A }, { truck_id: T.KCL202A }] },
        // transport trucks are not on the shift report: they never hold up Close shift
        { job_type_id: transport, trucks: [{ truck_id: T.KCL203A }] },
      ],
      confirm_moves: [],
    }),
  ]);
  expect(r.ok).toBe(true);
}

beforeAll(async () => {
  disp = await createUser("dispatcher", "naivasha", "Close Disp");
  clerk = await createUser("clerk", "naivasha", "Close Clerk");
  otherDisp = await createUser("dispatcher", "mombasa", "Close Other");
  today = await day(0);
  for (const p of ["KCL201A", "KCL202A", "KCL203A"]) T[p] = await addTruck(p, "naivasha");
  shunting = await idOf("job_types", "Container Shunting");
  transport = await idOf("job_types", "Transport / Delivery");
});

describe("closing a shift report", () => {
  it("lists the allocated trucks not reported yet", async () => {
    await as(disp, async (c) => {
      await allocate(c);
      await claims(c, clerk);
      expect((await saveLines(c, "KCL201A", [{ trips: 3 }])).ok).toBe(true);
      const r = await rpc(c, `public.close_shift($1, 'naivasha', 'Day')`, [today]);
      expect(r).toEqual({ ok: false, missing: ["KCL202A"], error: "Report these trucks first, or mark them NIL: KCL202A." });
    });
  });

  it("closes once every truck has trips or NIL; then nobody can change it", async () => {
    await as(disp, async (c) => {
      await allocate(c);
      await claims(c, clerk);
      await saveLines(c, "KCL201A", [{ trips: 3 }]);
      await saveLines(c, "KCL202A", [{ trips: 0, nil_reason: "no_cargo" }]);
      expect(await rpc(c, `public.close_shift($1, 'naivasha', 'Day')`, [today])).toEqual({ ok: true, already: false });
      const closed = await saveLines(c, "KCL201A", [{ trips: 4 }]);
      expect(closed.errors[0]).toMatchObject({ code: "closed" });
      const { rows } = await c.query(`select closed_by, closed_by_name from public.shift_reports where date = $1 and base_id = 'naivasha' and shift = 'Day'`, [today]);
      expect(rows[0].closed_by).toBe(clerk);
      expect(rows[0].closed_by_name).toBe("Close Clerk");
    });
  });

  it("an empty shift (nothing allocated) can be closed; a clerk of another base can't", async () => {
    await as(clerk, async (c) => {
      expect((await rpc(c, `public.close_shift($1, 'naivasha', '3rd')`, [today])).ok).toBe(true);
      expect((await rpc(c, `public.close_shift($1, 'mombasa', '3rd')`, [today])).ok).toBe(false);
    });
  });
});

describe("reopening", () => {
  it("only the base's dispatcher or an admin, with a reason", async () => {
    await as(clerk, async (c) => {
      await rpc(c, `public.close_shift($1, 'naivasha', '2nd')`, [today]);
      expect((await rpc(c, `public.reopen_shift($1, 'naivasha', '2nd', 'typo')`, [today])).error).toMatch(/permission to reopen/);
      await claims(c, otherDisp);
      expect((await rpc(c, `public.reopen_shift($1, 'naivasha', '2nd', 'typo')`, [today])).ok).toBe(false);
      await claims(c, disp);
      expect((await rpc(c, `public.reopen_shift($1, 'naivasha', '2nd', ' ')`, [today])).error).toBe("Say why it is being reopened.");
      expect(await rpc(c, `public.reopen_shift($1, 'naivasha', '2nd', 'Wrong gate pass on KCL201A')`, [today])).toEqual({ ok: true });
      const { rows } = await c.query(
        `select closed_at, closed_by_name, reopen_reason, reopened_by, reopened_by_name from public.shift_reports where date = $1 and base_id = 'naivasha' and shift = '2nd'`,
        [today],
      );
      expect(rows[0]).toEqual({
        closed_at: null,
        closed_by_name: null,
        reopen_reason: "Wrong gate pass on KCL201A",
        reopened_by: disp,
        reopened_by_name: "Close Disp",
      });
      expect((await rpc(c, `public.reopen_shift($1, 'naivasha', '2nd', 'again')`, [today])).error).toBe("This shift report isn't closed.");
    });
  });

  it("Nairobi has one whole-day shift report with every allocated truck", async () => {
    const nbi = await createUser("dispatcher", "nairobi", "Close Nairobi");
    const t1 = await addTruck("KCL204A", "nairobi");
    const t2 = await addTruck("KCL205A", "nairobi");
    const transportType = await idOf("job_types", "Transport / Delivery");
    await as(nbi, async (c) => {
      // 1st / 2nd / 3rd are Mombasa's: refused here
      expect(await rpc(c, `public.close_shift($1, 'nairobi', '1st')`, [today])).toEqual({
        ok: false,
        error: "Nairobi has one shift report for the whole day.",
      });
      const bad = await rpc(c, `public.save_trip_lines($1)`, [
        JSON.stringify({ date: today, base_id: "nairobi", shift: "2nd", truck_id: t1, lines: [{ trips: 1 }], confirm_containers: [] }),
      ]);
      expect(bad.errors[0].message).toBe("Nairobi has one shift report for the whole day.");
      // transport trucks are on the whole-day report: Close waits for them
      const a = await rpc(c, `public.save_allocation_plan($1)`, [
        JSON.stringify({
          date: today,
          base_id: "nairobi",
          jobs: [{ job_type_id: transportType, trucks: [{ truck_id: t1 }, { truck_id: t2 }] }],
          confirm_moves: [],
        }),
      ]);
      expect(a.ok).toBe(true);
      const ok = await rpc(c, `public.save_trip_lines($1)`, [
        JSON.stringify({ date: today, base_id: "nairobi", shift: "Day", truck_id: t1, lines: [{ trips: 2 }], confirm_containers: [] }),
      ]);
      expect(ok.ok).toBe(true);
      const missing = (await rpc(c, `public.close_shift($1, 'nairobi', 'Day')`, [today])).missing;
      expect(missing).toContain("KCL205A");
      expect(missing).not.toContain("KCL204A");
    });
    const { rows } = await pool.query(`select id, has_shifts from public.bases order by id`);
    expect(rows.find((b) => b.id === "mombasa").has_shifts).toBe(true);
    expect(rows.find((b) => b.id === "nairobi").has_shifts).toBe(false);
  });

  it("Packages Shunting (National Cement) is a shunting job type", async () => {
    const { rows } = await pool.query(`select is_shunting from public.job_types where name = 'Packages Shunting'`);
    expect(rows).toEqual([{ is_shunting: true }]);
  });
});
