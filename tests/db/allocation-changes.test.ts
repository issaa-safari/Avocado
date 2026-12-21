import { beforeAll, describe, expect, it } from "vitest";
import type { PoolClient } from "pg";
import { addTruck, as, createUser, day, idOf, pool } from "./helpers";

// Phase 5b: changing a saved allocation needs a reason; every change is logged.
// Everything runs inside rolled-back transactions (as), on Naivasha, with its own trucks.

let disp: string, clerk: string, admin: string, manager: string;
let today: string;
const T: Record<string, string> = {};
const D: Record<string, string> = {};
let transport: string, loading: string, cancelled: string, hanann: string;

type Row = { id?: string; truck_id: string; driver_id?: string | null; trailer_id?: string | null };
type Reasons = Record<string, { reason: string; note?: string }>;

const job = (trucks: Row[], extra: Record<string, unknown> = {}) => ({ job_type_id: transport, client_id: hanann, trucks, ...extra });

async function save(c: PoolClient, jobs: unknown[], reasons: Reasons = {}, moves: string[] = []) {
  const { rows } = await c.query(`select public.save_allocation_plan($1) r`, [
    JSON.stringify({ date: today, base_id: "naivasha", jobs, confirm_moves: moves, reasons }),
  ]);
  return rows[0].r;
}
async function lines(c: PoolClient, jobId: string) {
  return (
    await c.query(
      `select a.id, k.plate from public.allocation_trucks a join public.trucks k on k.id = a.truck_id
        where a.job_id = $1 and a.status = 'active' order by k.plate`,
      [jobId],
    )
  ).rows;
}
async function log(c: PoolClient) {
  return (
    await c.query(
      `select kind, detail, reason, note from public.allocation_changes where date = $1 and base_id = 'naivasha' order by created_at, kind`,
      [today],
    )
  ).rows;
}

beforeAll(async () => {
  disp = await createUser("dispatcher", "naivasha", "Chg Disp");
  clerk = await createUser("clerk", "naivasha", "Chg Clerk");
  admin = await createUser("admin", null, "Chg Admin");
  manager = await createUser("manager", null, "Chg Manager");
  today = await day(0);
  for (const p of ["KCH101A", "KCH102A", "KCH103A", "KCH104A"]) T[p] = await addTruck(p, "naivasha");
  for (const n of ["Chg Driver One", "Chg Driver Two"]) {
    D[n] = (await pool.query(`insert into public.drivers (full_name) values ($1) returning id`, [n])).rows[0].id;
  }
  transport = await idOf("job_types", "Transport / Delivery");
  loading = await idOf("statuses", "Loading");
  cancelled = await idOf("statuses", "Cancelled");
  hanann = (await pool.query(`select id from public.clients order by name limit 1`)).rows[0].id;
});

describe("changing a saved allocation", () => {
  it("the first save needs no reasons and logs nothing; who saved it is recorded", async () => {
    await as(disp, async (c) => {
      const r = await save(c, [job([{ truck_id: T.KCH101A }])]);
      expect(r.ok).toBe(true);
      expect(await log(c)).toEqual([]);
      const s = await c.query(`select saved_by from public.allocation_saves where date = $1 and base_id = 'naivasha'`, [today]);
      expect(s.rows[0].saved_by).toBe(disp);
    });
  });

  it("replacing a truck asks why, then logs it with the reason", async () => {
    await as(disp, async (c) => {
      const first = await save(c, [job([{ truck_id: T.KCH101A }])]);
      const [a] = await lines(c, first.job_ids[0]);
      const swap = [{ id: first.job_ids[0], ...job([{ id: a.id, truck_id: T.KCH102A }]) }];

      const refused = await save(c, swap);
      expect(refused.ok).toBe(false);
      expect(refused.errors[0]).toMatchObject({ code: "reason_required", key: a.id, message: "Say why: KCH101A replaced by KCH102A." });

      expect((await save(c, swap, { [a.id]: { reason: "other" } })).errors[0].code).toBe("note_required");
      expect((await save(c, swap, { [a.id]: { reason: "tired" } })).errors[0].code).toBe("reason_invalid");

      expect((await save(c, swap, { [a.id]: { reason: "breakdown", note: "gearbox" } })).ok).toBe(true);
      expect(await log(c)).toEqual([{ kind: "truck_replaced", detail: "KCH101A replaced by KCH102A", reason: "breakdown", note: "gearbox" }]);
      const old = await c.query(`select change_reason from public.allocation_trucks where id = $1`, [a.id]);
      expect(old.rows[0].change_reason).toBe("breakdown");
    });
  });

  it("taking a truck off, changing a driver, cancelling a job: each needs a reason; adding doesn't", async () => {
    await as(disp, async (c) => {
      const first = await save(c, [
        job([{ truck_id: T.KCH101A, driver_id: D["Chg Driver One"] }, { truck_id: T.KCH102A }]),
        job([{ truck_id: T.KCH103A }]),
      ]);
      const [a, b] = await lines(c, first.job_ids[0]);
      const [j1, j2] = first.job_ids;
      const edited = [
        { id: j1, ...job([{ id: a.id, truck_id: T.KCH101A, driver_id: D["Chg Driver Two"] }, { truck_id: T.KCH104A }]) },
        { id: j2, removed: true, trucks: [] },
      ];
      const r1 = await save(c, edited);
      expect(r1.errors.map((e: { key: string }) => e.key).sort()).toEqual([a.id, b.id, `job:${j2}`].sort());

      const r2 = await save(c, edited, {
        [a.id]: { reason: "driver_absent" },
        [b.id]: { reason: "client_changed" },
        [`job:${j2}`]: { reason: "client_changed", note: "vessel delayed" },
      });
      expect(r2.ok).toBe(true);
      const l = await log(c);
      expect(l).toEqual(
        expect.arrayContaining([
          { kind: "driver_changed", detail: "KCH101A: driver Chg Driver One → Chg Driver Two", reason: "driver_absent", note: null },
          { kind: "truck_removed", detail: "KCH102A taken off the job", reason: "client_changed", note: null },
          { kind: "job_cancelled", detail: "Job cancelled", reason: "client_changed", note: "vessel delayed" },
          { kind: "truck_added", detail: "KCH104A added", reason: null, note: null },
        ]),
      );
      expect(l).toHaveLength(4);
      // the cancelled job's truck carries the job's reason
      const t = await c.query(`select change_reason from public.allocation_trucks where job_id = $1`, [j2]);
      expect(t.rows[0].change_reason).toBe("client_changed");
    });
  });

  it("a driver filled in where there was none, and moving a truck between jobs here, need no reason", async () => {
    await as(disp, async (c) => {
      const first = await save(c, [job([{ truck_id: T.KCH101A }]), job([{ truck_id: T.KCH102A }])]);
      const [a] = await lines(c, first.job_ids[0]);
      const [b] = await lines(c, first.job_ids[1]);
      const r = await save(c, [
        { id: first.job_ids[0], ...job([{ id: a.id, truck_id: T.KCH101A, driver_id: D["Chg Driver One"] }, { truck_id: T.KCH102A }]) },
        { id: first.job_ids[1], ...job([]) },
      ]);
      expect(r).toMatchObject({ ok: true });
      const l = await log(c);
      expect(l.map((x: { kind: string; reason: string | null }) => [x.kind, x.reason]).sort()).toEqual([
        ["driver_changed", null],
        ["truck_moved", "moved"],
      ]);
      void b;
    });
  });
});

describe("one-tap status and adding a reported truck", () => {
  it("moves a job along and logs it; cancelling needs the reason screen", async () => {
    await as(disp, async (c) => {
      const first = await save(c, [job([{ truck_id: T.KCH101A }])]);
      const r = (await c.query(`select public.set_job_status($1, $2) r`, [first.job_ids[0], loading])).rows[0].r;
      expect(r).toEqual({ ok: true });
      expect(await log(c)).toEqual([{ kind: "status_changed", detail: "Status: Allocated → Loading", reason: null, note: null }]);
      const no = (await c.query(`select public.set_job_status($1, $2) r`, [first.job_ids[0], cancelled])).rows[0].r;
      expect(no.error).toMatch(/Cancel job/);
      // a clerk can't (same transaction, other login)
      await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: clerk, role: "authenticated" })]);
      const r2 = (await c.query(`select public.set_job_status($1, $2) r`, [first.job_ids[0], loading])).rows[0].r;
      expect(r2).toEqual({ ok: false, error: "You can't change this job." });
    });
  });

  it("adds a truck that reported trips to a job and links its trips", async () => {
    await as(disp, async (c) => {
      const first = await save(c, [job([{ truck_id: T.KCH101A }])]);
      const { rows: sr } = await c.query(
        `insert into public.shift_reports (date, shift, base_id) values ($1, 'Day', 'naivasha')
           on conflict (date, shift, base_id) do update set shift = excluded.shift returning id`,
        [today],
      );
      await c.query(`insert into public.trip_lines (shift_report_id, truck_id, trips) values ($1, $2, 2)`, [sr[0].id, T.KCH104A]);
      const r = (await c.query(`select public.add_truck_to_job($1, $2) r`, [first.job_ids[0], T.KCH104A])).rows[0].r;
      expect(r).toMatchObject({ ok: true, linked: 1 });
      const again = (await c.query(`select public.add_truck_to_job($1, $2) r`, [first.job_ids[0], T.KCH104A])).rows[0].r;
      expect(again.error).toMatch(/KCH104A is already on/);
      const l = await log(c);
      expect(l[0].detail).toBe("KCH104A added (had trips but wasn't on the allocation)");
    });
  });
});

describe("dashboard and who can read the log", () => {
  it("a wrong-entry fix is not counted as a change of plan", async () => {
    await as(disp, async (c) => {
      const first = await save(c, [job([{ truck_id: T.KCH101A }, { truck_id: T.KCH102A }])]);
      const [a, b] = await lines(c, first.job_ids[0]);
      await save(c, [{ id: first.job_ids[0], ...job([{ id: a.id, truck_id: T.KCH103A }, { id: b.id, truck_id: T.KCH104A }]) }], {
        [a.id]: { reason: "wrong_entry" },
        [b.id]: { reason: "breakdown" },
      });
      await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: manager, role: "authenticated" })]);
      const t = (await c.query(`select public.dashboard_trends($1, $1, 'naivasha') t`, [today])).rows[0].t;
      expect(t.days[0].replaced).toBe(1);
    });
  });

  it("staff read today's log; logged-out users can't; nobody writes it directly", async () => {
    await as(clerk, async (c) => {
      await expect(c.query(`select * from public.allocation_changes`)).resolves.toBeDefined();
      await expect(
        c.query(`insert into public.allocation_changes (date, base_id, job_id, kind, detail) values (current_date, 'naivasha', gen_random_uuid(), 'job_added', 'x')`),
      ).rejects.toThrow(/permission denied|row-level security/);
    });
    await as(null, async (c) => {
      await expect(c.query(`select * from public.allocation_changes`)).rejects.toThrow(/permission denied/);
    });
    void admin;
  });
});
