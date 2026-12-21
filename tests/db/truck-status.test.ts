import { beforeAll, describe, expect, it } from "vitest";
import type { PoolClient } from "pg";
import { addTruck, as, createUser, day, idOf } from "./helpers";

// Each truck on a job has its own status: the job's by default, and a truck can differ
// (job On Way, one truck Arrived).

let admin: string;
let date: string;
const T: Record<string, string> = {};
const S: Record<string, string> = {};
let transport: string;

const rpc = async (c: PoolClient, sql: string, params: unknown[]) => (await c.query(`select ${sql} r`, params)).rows[0].r;
type Line = { id?: string; truck_id: string; status_id?: string | null };
const save = (c: PoolClient, job: { id?: string; status_id: string; trucks: Line[] }) =>
  rpc(c, `public.save_allocations($1)`, [
    JSON.stringify({ date, base_id: "naivasha", jobs: [{ job_type_id: transport, ...job }], confirm_moves: [], reasons: {} }),
  ]);
const lines = async (c: PoolClient) =>
  (
    await c.query(
      `select k.plate, a.id, a.truck_status_id, coalesce(ts.name, s.name) status
         from public.allocation_trucks a join public.trucks k on k.id = a.truck_id
         join public.allocation_jobs j on j.id = a.job_id
         left join public.statuses s on s.id = j.status_id left join public.statuses ts on ts.id = a.truck_status_id
        where a.date = $1 and a.base_id = 'naivasha' and a.status = 'active' order by k.plate`,
      [date],
    )
  ).rows as { plate: string; id: string; truck_status_id: string | null; status: string }[];
const log = async (c: PoolClient) =>
  (await c.query(`select detail from public.allocation_changes where date = $1 and base_id = 'naivasha' order by created_at, detail`, [date])).rows.map(
    (r) => r.detail,
  );

beforeAll(async () => {
  admin = await createUser("admin", null, "Status Admin");
  date = await day(-71);
  for (const p of ["KTS101A", "KTS102A", "KTS103A"]) T[p] = await addTruck(p, "naivasha");
  for (const n of ["On Way", "Arrived", "Offloaded", "On Way Back", "Cancelled", "Replaced"]) S[n] = await idOf("statuses", n);
  transport = await idOf("job_types", "Transport / Delivery");
});

// Each `as` is rolled back: every test starts from this job (On Way; KTS101A Arrived).
const start = async (c: PoolClient): Promise<string> => {
  const r = await save(c, {
    status_id: S["On Way"],
    trucks: [
      { truck_id: T.KTS101A, status_id: S["Arrived"] },
      { truck_id: T.KTS102A, status_id: S["On Way"] },
      { truck_id: T.KTS103A },
    ],
  });
  expect(r.ok).toBe(true);
  return r.job_ids[0];
};

describe("a status per truck", () => {

  it("there is an Arrived status, after On Way", async () => {
    await as(admin, async (c) => {
      const { rows } = await c.query(`select name from public.statuses where name in ('On Way', 'Arrived', 'Offloaded') order by sort_order`);
      expect(rows.map((r) => r.name)).toEqual(["On Way", "Arrived", "Offloaded"]);
    });
  });

  it("saves a truck's own status; one equal to the job's is stored as the job's", async () => {
    await as(admin, async (c) => {
      await start(c);
      const ls = await lines(c);
      expect(ls.map((l) => [l.plate, l.status, l.truck_status_id !== null])).toEqual([
        ["KTS101A", "Arrived", true],
        ["KTS102A", "On Way", false],
        ["KTS103A", "On Way", false],
      ]);
    });
  });

  it("changing a saved truck's status in the form is logged, with no reason asked", async () => {
    await as(admin, async (c) => {
      const jobId = await start(c);
      const ls = await lines(c);
      const r = await save(c, {
        id: jobId,
        status_id: S["On Way"],
        trucks: ls.map((l) => ({ id: l.id, truck_id: T[l.plate], status_id: l.plate === "KTS102A" ? S["Arrived"] : l.truck_status_id })),
      });
      expect(r.ok).toBe(true);
      expect((await lines(c)).find((l) => l.plate === "KTS102A")?.status).toBe("Arrived");
      expect(await log(c)).toContain("KTS102A: On Way → Arrived");
    });
  });

  it("set_truck_status: one tap for one truck; null goes back to the job's status", async () => {
    await as(admin, async (c) => {
      await start(c);
      const l3 = (await lines(c)).find((l) => l.plate === "KTS103A")!;
      expect(await rpc(c, `public.set_truck_status($1, $2)`, [l3.id, S["Arrived"]])).toEqual({ ok: true });
      expect((await lines(c)).find((l) => l.plate === "KTS103A")?.status).toBe("Arrived");
      expect(await log(c)).toContain("KTS103A: On Way → Arrived");

      expect((await rpc(c, `public.set_truck_status($1, $2)`, [l3.id, S["Cancelled"]])).ok).toBe(false);
      expect((await rpc(c, `public.set_truck_status($1, $2)`, [l3.id, S["Replaced"]])).ok).toBe(false);

      expect(await rpc(c, `public.set_truck_status($1, $2)`, [l3.id, null])).toEqual({ ok: true });
      const back = (await lines(c)).find((l) => l.plate === "KTS103A")!;
      expect([back.status, back.truck_status_id]).toEqual(["On Way", null]);
    });
  });

  it("a job's status change sets it for every truck of the job", async () => {
    await as(admin, async (c) => {
      const jobId = await start(c);
      expect(await rpc(c, `public.set_job_status($1, $2)`, [jobId, S["On Way Back"]])).toEqual({ ok: true });
      const ls = await lines(c);
      expect(ls.map((l) => l.status)).toEqual(["On Way Back", "On Way Back", "On Way Back"]);
      // Stage 2B: each truck now holds its own step (the job's status moves trucks forward, never back)
      expect(ls.every((l) => l.truck_status_id === S["On Way Back"])).toBe(true);
    });
  });

  it("refuses Cancelled as a truck's status in the form; the dashboard and history show the truck's own", async () => {
    await as(admin, async (c) => {
      const jobId = await start(c);
      await rpc(c, `public.set_job_status($1, $2)`, [jobId, S["On Way Back"]]);
      const ls = await lines(c);
      const bad = await save(c, {
        id: jobId,
        status_id: S["On Way Back"],
        trucks: ls.map((l) => ({ id: l.id, truck_id: T[l.plate], status_id: l.plate === "KTS101A" ? S["Cancelled"] : null })),
      });
      expect(bad.errors[0]).toMatchObject({ field: "status", code: "invalid", row: 0 });

      await rpc(c, `public.set_truck_status($1, $2)`, [ls[0].id, S["Offloaded"]]);
      const fleet = await c.query(`select plate, status from public.fleet_status($1, 'naivasha') where plate like 'KTS10%' order by plate`, [date]);
      expect(fleet.rows).toEqual([
        { plate: "KTS101A", status: "Offloaded" },
        { plate: "KTS102A", status: "On Way Back" },
        { plate: "KTS103A", status: "On Way Back" },
      ]);
      const hist = await c.query(
        `select truck, job_status, truck_status from public.history_allocations where date = $1 and base_id = 'naivasha' and plan = 'active' order by truck`,
        [date],
      );
      expect(hist.rows[0]).toEqual({ truck: "KTS101A", job_status: "On Way Back", truck_status: "Offloaded" });
      expect(hist.rows[1]).toEqual({ truck: "KTS102A", job_status: "On Way Back", truck_status: "On Way Back" });
    });
  });
});
