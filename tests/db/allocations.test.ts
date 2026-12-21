import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PoolClient } from "pg";
import { addTruck, as, createUser, day, idOf, pool } from "./helpers";

// Business rules for saving allocations (section 4, rules 1-3), through public.save_allocation_plan (the app's save).

let mbs: string, nbi: string, clerk: string, admin: string;
let today: string, yesterday: string, lastWeek: string;
let T: Record<string, string>; // trucks by plate
let D: Record<string, string>; // drivers
let R: Record<string, string>; // trailers
let jt: { transport: string; container: string };
let st: { allocated: string; loading: string; cancelled: string };
let cl: { hanann: string; msc: string };
let pl: { naivasha: string; port: string; mavuno: string };

type Row = { id?: string; truck_id?: string; trailer_id?: string | null; driver_id?: string | null; remarks?: string };
type Job = {
  id?: string;
  removed?: boolean;
  job_type_id?: string;
  status_id?: string;
  client_id?: string;
  to_place_id?: string;
  from_place_id?: string;
  vessel?: string;
  note?: string;
  trucks: Row[];
};
type Result = {
  ok: boolean;
  job_ids?: string[];
  replaced?: number;
  errors?: { job?: number; row?: number; field?: string; code: string; message: string; can_move?: boolean; truck_id?: string }[];
};

type Reasons = Record<string, { reason: string; note?: string }>;
async function save(
  c: PoolClient,
  base: string,
  jobs: Job[],
  opts: { date?: string; moves?: string[]; reasons?: Reasons } = {},
): Promise<Result> {
  const { rows } = await c.query(`select public.save_allocation_plan($1) as r`, [
    JSON.stringify({ date: opts.date ?? today, base_id: base, jobs, confirm_moves: opts.moves ?? [], reasons: opts.reasons ?? {} }),
  ]);
  return rows[0].r;
}

async function active(c: PoolClient, jobId: string) {
  const { rows } = await c.query(
    `select a.id, k.plate, a.driver_id, a.trailer_id, a.remarks
       from public.allocation_trucks a join public.trucks k on k.id = a.truck_id
      where a.job_id = $1 and a.status = 'active' order by k.plate`,
    [jobId],
  );
  return rows;
}

beforeAll(async () => {
  admin = await createUser("admin", null, "Alloc Admin");
  mbs = await createUser("dispatcher", "mombasa", "Majohn Alloc");
  nbi = await createUser("dispatcher", "nairobi", "Caleb Alloc");
  clerk = await createUser("clerk", "mombasa", "Clerk Alloc");
  today = await day(0);
  yesterday = await day(-1);
  lastWeek = await day(-7);
  T = {};
  for (const p of ["KDX563S", "KDX572R", "KDX568S", "KDV655V", "KDA911A"]) T[p] = await addTruck(p);
  D = {};
  for (const n of ["Peter Otieno", "John Kamau", "Ali Hassan"]) {
    const { rows } = await pool.query(`insert into public.drivers (full_name) values ($1) returning id`, [n]);
    D[n] = rows[0].id;
  }
  R = {};
  for (const p of ["ZJ3203", "ZF1001"]) {
    const { rows } = await pool.query(`insert into public.trailers (plate) values ($1) on conflict (plate) do update set active = true returning id`, [p]);
    R[p] = rows[0].id;
  }
  jt = { transport: await idOf("job_types", "Transport / Delivery"), container: await idOf("job_types", "Container Shunting") };
  st = {
    allocated: await idOf("statuses", "Allocated"),
    loading: await idOf("statuses", "Loading"),
    cancelled: await idOf("statuses", "Cancelled"),
  };
  cl = { hanann: await idOf("clients", "HANANN INVESTMENT COMPANY LTD"), msc: await idOf("clients", "MSC") };
  pl = { naivasha: await idOf("places", "NAIVASHA ICD"), port: await idOf("places", "PORT"), mavuno: await idOf("places", "MAVUNO") };
});

afterAll(async () => {
  await pool.end();
});

const hanannJob = (trucks: Row[]): Job => ({
  job_type_id: jt.transport,
  client_id: cl.hanann,
  from_place_id: pl.port,
  to_place_id: pl.naivasha,
  trucks,
});

describe("saving an allocation", () => {
  it("creates a job with its trucks, default status Allocated, audit-logged", async () => {
    await as(mbs, async (c) => {
      const r = await save(c, "mombasa", [
        hanannJob([
          { truck_id: T.KDX563S, driver_id: D["Peter Otieno"], trailer_id: R.ZJ3203 },
          { truck_id: T.KDX572R, driver_id: D["John Kamau"], remarks: "loading 2x20" },
        ]),
      ]);
      expect(r.ok).toBe(true);
      const jobId = r.job_ids![0];
      const { rows } = await c.query(`select status_id, created_by, date::text as d, base_id from public.allocation_jobs where id = $1`, [jobId]);
      expect(rows[0]).toEqual({ status_id: st.allocated, created_by: mbs, d: today, base_id: "mombasa" });
      expect((await active(c, jobId)).map((x) => x.plate)).toEqual(["KDX563S", "KDX572R"]);
      await c.query("reset role");
      const audit = await c.query(
        `select count(*)::int as n from public.audit_log where user_id = $1 and table_name = 'allocation_trucks' and action = 'INSERT'`,
        [mbs],
      );
      expect(audit.rows[0].n).toBe(2);
    });
  });

  it("requires a job type and a truck on every line", async () => {
    await as(mbs, async (c) => {
      const r = await save(c, "mombasa", [{ trucks: [{ driver_id: D["Ali Hassan"] }] }]);
      expect(r.ok).toBe(false);
      expect(r.errors!.map((e) => [e.field, e.code])).toEqual([
        ["job_type", "required"],
        ["truck", "required"],
      ]);
    });
  });

  it("refuses the same truck, driver or trailer twice in one allocation", async () => {
    await as(mbs, async (c) => {
      const r = await save(c, "mombasa", [
        hanannJob([{ truck_id: T.KDX563S, driver_id: D["Peter Otieno"], trailer_id: R.ZJ3203 }]),
        { job_type_id: jt.container, trucks: [{ truck_id: T.KDX563S, driver_id: D["Peter Otieno"], trailer_id: R.ZJ3203 }] },
      ]);
      expect(r.ok).toBe(false);
      expect(r.errors!.map((e) => `${e.job}/${e.row} ${e.field} ${e.code}`)).toEqual([
        "1/0 truck duplicate",
        "1/0 driver duplicate",
        "1/0 trailer duplicate",
      ]);
      expect(r.errors![0].message).toBe("KDX563S is twice on this allocation.");
    });
  });
});

describe("rule 1: one active allocation per truck per day — change of plan", () => {
  it("asks 'Change of plan? … Move it?' and changes nothing until confirmed", async () => {
    await as(mbs, async (c) => {
      const first = await save(c, "mombasa", [hanannJob([{ truck_id: T.KDX563S }])]);
      const r = await save(c, "mombasa", [{ job_type_id: jt.container, client_id: cl.msc, trucks: [{ truck_id: T.KDX563S }] }]);
      expect(r.ok).toBe(false);
      expect(r.errors![0]).toMatchObject({
        job: 0,
        row: 0,
        field: "truck",
        code: "truck_busy",
        can_move: true,
        truck_id: T.KDX563S,
        message: "Change of plan? KDX563S is already on HANANN INVESTMENT COMPANY LTD → NAIVASHA ICD (Mombasa). Move it?",
      });
      expect(await active(c, first.job_ids![0])).toHaveLength(1);
    });
  });

  it("on confirm, keeps the old line as 'replaced' and links it to the new one", async () => {
    await as(mbs, async (c) => {
      const first = await save(c, "mombasa", [hanannJob([{ truck_id: T.KDX563S, driver_id: D["Peter Otieno"] }])]);
      const r = await save(
        c,
        "mombasa",
        [{ job_type_id: jt.container, client_id: cl.msc, trucks: [{ truck_id: T.KDX563S, driver_id: D["Peter Otieno"] }] }],
        { moves: [T.KDX563S] },
      );
      expect(r).toMatchObject({ ok: true, replaced: 1 });
      const { rows } = await c.query(
        `select status, replaced_at is not null as has_time, replaced_by, replaced_by_row from public.allocation_trucks
          where job_id = $1`,
        [first.job_ids![0]],
      );
      const [newLine] = await active(c, r.job_ids![0]);
      expect(rows[0]).toEqual({ status: "replaced", has_time: true, replaced_by: mbs, replaced_by_row: newLine.id });
      // the driver moved with the truck, so no driver conflict
      expect(newLine.driver_id).toBe(D["Peter Otieno"]);
    });
  });

  it("rule 2: a truck on Nairobi's list can't silently appear on Mombasa's", async () => {
    // Nairobi's list (committed, so Mombasa's dispatcher sees it in a separate transaction)
    const nbiJob = await pool.query(
      `insert into public.allocation_jobs (date, base_id, job_type_id, to_place_id) values ($1, 'nairobi', $2, $3) returning id`,
      [today, jt.transport, pl.mavuno],
    );
    const line = await pool.query(`insert into public.allocation_trucks (job_id, truck_id) values ($1, $2) returning id`, [
      nbiJob.rows[0].id,
      T.KDX568S,
    ]);
    try {
      await as(mbs, async (c) => {
        const r = await save(c, "mombasa", [hanannJob([{ truck_id: T.KDX568S }])]);
        expect(r.errors![0].message).toBe("Change of plan? KDX568S is already on Transport / Delivery → MAVUNO (Nairobi). Move it?");
        const moved = await save(c, "mombasa", [hanannJob([{ truck_id: T.KDX568S }])], { moves: [T.KDX568S] });
        expect(moved.ok).toBe(true);
        const { rows } = await c.query(`select status from public.allocation_trucks where id = $1`, [line.rows[0].id]);
        expect(rows[0].status).toBe("replaced");
      });
    } finally {
      await pool.query(`delete from public.allocation_jobs where id = $1`, [nbiJob.rows[0].id]);
    }
  });

  it("moving a truck between your own jobs in one save needs no confirmation", async () => {
    await as(mbs, async (c) => {
      const first = await save(c, "mombasa", [
        hanannJob([{ truck_id: T.KDX563S }, { truck_id: T.KDX572R }]),
      ]);
      const [a, b] = await active(c, first.job_ids![0]);
      const r = await save(c, "mombasa", [
        { id: first.job_ids![0], ...hanannJob([{ id: a.id, truck_id: T.KDX563S }]) },
        { job_type_id: jt.container, client_id: cl.msc, trucks: [{ truck_id: T.KDX572R }] },
      ]);
      expect(r).toMatchObject({ ok: true, replaced: 1 });
      const { rows } = await c.query(`select replaced_by_row from public.allocation_trucks where id = $1`, [b.id]);
      expect(rows[0].replaced_by_row).toBe((await active(c, r.job_ids![1]))[0].id);
    });
  });
});

describe("rule 3: a driver or trailer can't be on two trucks the same day", () => {
  it("refuses a driver already driving another truck today, and says where", async () => {
    await as(mbs, async (c) => {
      await save(c, "mombasa", [hanannJob([{ truck_id: T.KDX563S, driver_id: D["Peter Otieno"] }])]);
      const r = await save(c, "mombasa", [{ job_type_id: jt.container, trucks: [{ truck_id: T.KDX572R, driver_id: D["Peter Otieno"] }] }]);
      expect(r.errors).toEqual([
        expect.objectContaining({
          field: "driver",
          code: "driver_busy",
          message: "Peter Otieno is already driving KDX563S on HANANN INVESTMENT COMPANY LTD → NAIVASHA ICD (Mombasa).",
        }),
      ]);
    });
  });

  it("refuses a trailer already on another truck today", async () => {
    await as(mbs, async (c) => {
      await save(c, "mombasa", [hanannJob([{ truck_id: T.KDX563S, trailer_id: R.ZJ3203 }])]);
      const r = await save(c, "mombasa", [{ job_type_id: jt.container, trucks: [{ truck_id: T.KDX572R, trailer_id: R.ZJ3203 }] }]);
      expect(r.errors![0]).toMatchObject({ field: "trailer", code: "trailer_busy" });
      expect(r.errors![0].message).toMatch(/^Trailer ZJ3203 is already on KDX563S/);
    });
  });

  it("the same driver on another day is fine", async () => {
    await as(mbs, async (c) => {
      await save(c, "mombasa", [hanannJob([{ truck_id: T.KDX563S, driver_id: D["Peter Otieno"] }])], { date: yesterday });
      const r = await save(c, "mombasa", [hanannJob([{ truck_id: T.KDX572R, driver_id: D["Peter Otieno"] }])]);
      expect(r.ok).toBe(true);
    });
  });

  it("two lines can swap drivers and trailers in one save", async () => {
    await as(mbs, async (c) => {
      const first = await save(c, "mombasa", [
        hanannJob([
          { truck_id: T.KDX563S, driver_id: D["Peter Otieno"], trailer_id: R.ZJ3203 },
          { truck_id: T.KDX572R, driver_id: D["John Kamau"], trailer_id: R.ZF1001 },
        ]),
      ]);
      const [a, b] = await active(c, first.job_ids![0]);
      const r = await save(c, "mombasa", [
        {
          id: first.job_ids![0],
          ...hanannJob([
            { id: a.id, truck_id: T.KDX563S, driver_id: D["John Kamau"], trailer_id: R.ZF1001 },
            { id: b.id, truck_id: T.KDX572R, driver_id: D["Peter Otieno"], trailer_id: R.ZJ3203 },
          ]),
        },
      ], { reasons: { [a.id]: { reason: "wrong_entry" }, [b.id]: { reason: "wrong_entry" } } });
      expect(r).toMatchObject({ ok: true, replaced: 0 });
      const after = await active(c, first.job_ids![0]);
      expect(after.map((x) => [x.plate, x.driver_id])).toEqual([
        ["KDX563S", D["John Kamau"]],
        ["KDX572R", D["Peter Otieno"]],
      ]);
    });
  });
});

describe("editing and removing", () => {
  it("editing a line in place updates it (no plan change); swapping the truck replaces it", async () => {
    await as(mbs, async (c) => {
      const first = await save(c, "mombasa", [hanannJob([{ truck_id: T.KDX563S }])]);
      const [a] = await active(c, first.job_ids![0]);
      const edit = await save(c, "mombasa", [
        { id: first.job_ids![0], ...hanannJob([{ id: a.id, truck_id: T.KDX563S, remarks: "via Mariakani" }]), status_id: st.loading },
      ]);
      expect(edit).toMatchObject({ ok: true, replaced: 0 });
      expect((await active(c, first.job_ids![0]))[0]).toMatchObject({ id: a.id, remarks: "via Mariakani" });
      const job = await c.query(`select status_id from public.allocation_jobs where id = $1`, [first.job_ids![0]]);
      expect(job.rows[0].status_id).toBe(st.loading);

      const swap = await save(c, "mombasa", [{ id: first.job_ids![0], ...hanannJob([{ id: a.id, truck_id: T.KDV655V }]) }], {
        reasons: { [a.id]: { reason: "breakdown" } },
      });
      expect(swap).toMatchObject({ ok: true, replaced: 1 });
      const [n] = await active(c, first.job_ids![0]);
      expect(n.plate).toBe("KDV655V");
      const old = await c.query(`select status, replaced_by_row from public.allocation_trucks where id = $1`, [a.id]);
      expect(old.rows[0]).toEqual({ status: "replaced", replaced_by_row: n.id });
    });
  });

  it("a line left out of a job is kept as replaced (history), not deleted", async () => {
    await as(mbs, async (c) => {
      const first = await save(c, "mombasa", [hanannJob([{ truck_id: T.KDX563S }, { truck_id: T.KDX572R }])]);
      const [a, b] = await active(c, first.job_ids![0]);
      const r = await save(c, "mombasa", [{ id: first.job_ids![0], ...hanannJob([{ id: a.id, truck_id: T.KDX563S }]) }], {
        reasons: { [b.id]: { reason: "client_changed" } },
      });
      expect(r).toMatchObject({ ok: true, replaced: 1 });
      const { rows } = await c.query(`select status, replaced_by_row from public.allocation_trucks where id = $1`, [b.id]);
      expect(rows[0]).toEqual({ status: "replaced", replaced_by_row: null });
    });
  });

  it("removing a job cancels it and frees its trucks", async () => {
    await as(mbs, async (c) => {
      const first = await save(c, "mombasa", [hanannJob([{ truck_id: T.KDX563S }])]);
      const r = await save(c, "mombasa", [{ id: first.job_ids![0], removed: true, trucks: [] }], {
        reasons: { [`job:${first.job_ids![0]}`]: { reason: "client_changed" } },
      });
      expect(r).toMatchObject({ ok: true, replaced: 1 });
      const job = await c.query(`select status_id from public.allocation_jobs where id = $1`, [first.job_ids![0]]);
      expect(job.rows[0].status_id).toBe(st.cancelled);
      // truck is free again without confirmation
      expect((await save(c, "mombasa", [hanannJob([{ truck_id: T.KDX563S }])])).ok).toBe(true);
    });
  });
});

describe("who may save", () => {
  it("Nairobi's dispatcher can save Nairobi's list", async () => {
    await as(nbi, async (c) => {
      expect((await save(c, "nairobi", [{ job_type_id: jt.transport, to_place_id: pl.mavuno, trucks: [{ truck_id: T.KDA911A }] }])).ok).toBe(true);
    });
  });
  it("not for another base", async () => {
    await as(mbs, async (c) => {
      const r = await save(c, "nairobi", [hanannJob([{ truck_id: T.KDA911A }])]);
      expect(r.errors![0].code).toBe("forbidden");
    });
  });
  it("not for last week", async () => {
    await as(mbs, async (c) => {
      expect((await save(c, "mombasa", [hanannJob([{ truck_id: T.KDA911A }])], { date: lastWeek })).errors![0].code).toBe(
        "forbidden",
      );
    });
  });
  it("not a clerk, not logged out", async () => {
    await as(clerk, async (c) => {
      expect((await save(c, "mombasa", [hanannJob([{ truck_id: T.KDA911A }])])).errors![0].code).toBe("forbidden");
    });
    await as(null, async (c) => {
      await expect(save(c, "mombasa", [])).rejects.toThrow(/permission denied/);
    });
  });
  it("can't edit another base's job by sending its id", async () => {
    const other = await pool.query(
      `insert into public.allocation_jobs (date, base_id, job_type_id) values ($1, 'nairobi', $2) returning id`,
      [today, jt.transport],
    );
    try {
      await as(mbs, async (c) => {
        const r = await save(c, "mombasa", [{ id: other.rows[0].id, job_type_id: jt.container, note: "hijack", trucks: [] }]);
        expect(r.errors![0].code).toBe("job_not_found");
      });
    } finally {
      await pool.query(`delete from public.allocation_jobs where id = $1`, [other.rows[0].id]);
    }
  });
  it("admin can save for any base", async () => {
    await as(admin, async (c) => {
      expect((await save(c, "naivasha", [hanannJob([{ truck_id: T.KDA911A }])])).ok).toBe(true);
    });
  });
});
