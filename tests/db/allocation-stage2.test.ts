import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PoolClient } from "pg";
import { addTruck, as, asFails, createUser, day, pool } from "./helpers";

// Stage 2: owner first, Job File rule, no-file reasons, client not known, exact sites, notes, crew.
let dispatcher: string, clerk: string, jc: string, otherBase: string;
let today: string, jobType: string;
const C: Record<string, string> = {};
const T: Record<string, string> = {};
const P: Record<string, string> = {};
const S = "ethos-apft";
const FILES = ["SAL-ORD-2026-81001", "SAL-ORD-2026-81002", "SAL-ORD-2026-81002-1", "SAL-ORD-2026-81003", "SAL-ORD-2026-81004", "SAL-ORD-2026-81005"];

async function userWith(perms: string[], name: string) {
  const { rows } = await pool.query(`insert into auth.users (email) values ($1) returning id`, [`${name}.${Math.random().toString(36).slice(2, 8)}@test.local`]);
  await pool.query(`insert into public.profiles (id, full_name, role, permissions, all_bases) values ($1, $2, null, $3, true)`, [rows[0].id, name, perms]);
  return rows[0].id as string;
}
async function mapName(name: string, client: string | null) {
  await pool.query(
    `insert into public.client_ethos_names (source_system, ethos_name, kind, client_id, decided_at) values ($1, $2, $3, $4, now())
     on conflict (source_system, ethos_name) do update set kind = excluded.kind, client_id = excluded.client_id, decided_at = now()`,
    [S, name, client ? "owner" : "not_owner", client]);
}
async function plan(c: PoolClient, jobs: object[], opts: { reasons?: object } = {}) {
  const { rows } = await c.query(`select public.save_allocation_plan($1) r`, [
    JSON.stringify({ date: today, base_id: "mombasa", jobs, confirm_moves: [], reasons: opts.reasons ?? {} })]);
  return rows[0].r;
}
async function line(c: PoolClient, job: string, truck: string) {
  return (await c.query(`select id, job_file, job_file_state from public.allocation_trucks where job_id = $1 and truck_id = $2 and status = 'active'`, [job, truck])).rows[0];
}
async function jobWithTrucks(client: string | null, trucks: string[], file: string | null = null) {
  const job = (await pool.query(`insert into public.allocation_jobs (date, base_id, client_id, job_type_id) values ($1, 'mombasa', $2, $3) returning id`,
    [today, client, jobType])).rows[0].id as string;
  const ids: string[] = [];
  for (const t of trucks) {
    ids.push((await pool.query(`insert into public.allocation_trucks (job_id, date, base_id, truck_id, job_file) values ($1, $2, 'mombasa', $3, $4) returning id`,
      [job, today, t, file])).rows[0].id);
  }
  return { job, ids };
}

beforeAll(async () => {
  today = await day(0);
  dispatcher = await createUser("dispatcher", "mombasa", "Dispatcher S2");
  clerk = await createUser("clerk", "mombasa", "Clerk S2");
  otherBase = await createUser("dispatcher", "nairobi", "Dispatcher Nbi S2");
  jc = await userWith(["job_control"], "JC S2");
  jobType = (await pool.query(`select id from public.job_types order by name limit 1`)).rows[0].id;
  for (const n of ["Maisha", "Sumcor", "Roofings"]) C[n] = (await pool.query(`insert into public.clients (name, free_hours) values ($1, 3) returning id`, [`S2 ${n}`])).rows[0].id;
  for (const p of ["KS2001A", "KS2002A", "KS2003A", "KS2004A", "KS2005A", "KS2006A", "KS2007A", "KS2008A", "KS2009A", "KS2010A"]) T[p] = await addTruck(p);
  for (const n of ["S2 Port", "S2 Athi River"]) P[n] = (await pool.query(`insert into public.places (name) values ($1) returning id`, [n])).rows[0].id;
  await pool.query(`insert into public.ethos_sales_orders (name, docstatus, status, customer_name, consignee, bl_number, description, created_at) values
    ('SAL-ORD-2026-81001', 1, 'To Deliver and Bill', 'S2 Autoports AC', 'S2 Maisha Minerals', 'BLS2001', 'Fertilizer bags', now() - interval '20 days'),
    ('SAL-ORD-2026-81002', 2, 'Cancelled', 'S2 ABDI', 'S2 Sumcor Ltd', 'BLS2002', 'Steel for SHAMCOR', now() - interval '10 days'),
    ('SAL-ORD-2026-81002-1', 1, 'To Deliver and Bill', 'S2 ABDI', 'S2 Sumcor Ltd', 'BLS2002', 'Steel for SHAMCOR', now() - interval '9 days'),
    ('SAL-ORD-2026-81003', 1, 'To Deliver and Bill', 'S2 Unknown Payer', 'S2 Unknown Consignee', 'BLS2003', 'Mixed', now() - interval '5 days'),
    ('SAL-ORD-2026-81004', 1, 'Completed', 'S2 Autoports AC', 'S2 Maisha Minerals', 'BLS2004', 'Done', now() - interval '30 days'),
    ('SAL-ORD-2026-81005', 1, 'To Deliver', 'S2 Autoports AC', 'S2 Maisha Minerals', 'BLS2005', 'Second Maisha file', now() - interval '1 day')`);
  await pool.query(`insert into public.ethos_so_items (so_name, idx, item_code, container_no) values ('SAL-ORD-2026-81001', 1, 'X', 'MSKU7654321')`);
  await mapName("S2 Maisha Minerals", C.Maisha);
  await mapName("S2 Autoports AC", null);
  await mapName("S2 Sumcor Ltd", C.Sumcor);
  await mapName("S2 ABDI", null);
});

// each test starts with none of its trucks allocated (committed jobs from earlier tests removed)
beforeEach(async () => {
  if (Object.keys(T).length) await pool.query(`delete from public.allocation_jobs where id in (select job_id from public.allocation_trucks where truck_id = any($1))`, [Object.values(T)]);
});

afterAll(async () => {
  const trucks = Object.values(T), clients = Object.values(C);
  await pool.query(`delete from public.allocation_jobs where id in (select job_id from public.allocation_trucks where truck_id = any($1))`, [trucks]);
  await pool.query(`delete from public.allocation_jobs where client_id = any($1)`, [clients]);
  await pool.query(`delete from public.ethos_delivery_notes where name like 'MAT-DN-2026-81%'`);
  await pool.query(`delete from public.ethos_delivery_trips where name like 'MAT-DT-2026-81%'`);
  await pool.query(`delete from public.ethos_so_items where so_name = any($1)`, [FILES]);
  await pool.query(`delete from public.ethos_sales_orders where name = any($1)`, [FILES]);
  await pool.query(`delete from public.client_ethos_names where ethos_name like 'S2 %'`);
  await pool.query(`delete from public.driver_ethos_ids where ethos_id like 'HR-DRI-2026-81%'`);
  await pool.query(`delete from public.trailer_ethos_ids where ethos_id like 'ZS2%'`);
  await pool.query(`update public.trucks set usual_driver_id = null, usual_trailer_id = null where id = any($1)`, [trucks]);
  await pool.query(`delete from public.drivers where full_name like 'S2 DRIVER%'`);
  await pool.query(`delete from public.trailers where plate like 'ZS2%'`);
  await pool.query(`delete from public.trucks where id = any($1)`, [trucks]);
  await pool.query(`delete from public.places where id = any($1)`, [Object.values(P)]);
  await pool.query(`delete from public.clients where id = any($1)`, [clients]);
});

describe("the Job File must be the cargo owner's (enforced in the database)", () => {
  it("Maisha's file (payer Autoports) is accepted; Sumcor's file is refused with a clear message", async () => {
    const { ids } = await jobWithTrucks(C.Maisha, [T.KS2001A]);
    const ok = await as(dispatcher, async (c) => (await c.query(`select public.set_job_file($1, 'SAL-ORD-2026-81001') r`, [ids[0]])).rows[0].r);
    expect(ok).toMatchObject({ ok: true, job_file: "SAL-ORD-2026-81001" });
    const bad = await as(dispatcher, async (c) => (await c.query(`select public.set_job_file($1, 'SAL-ORD-2026-81002') r`, [ids[0]])).rows[0].r);
    expect(bad).toEqual({ ok: false, error: "Job File SAL-ORD-2026-81002-1 is cargo of S2 Sumcor, not S2 Maisha." });
  });

  it("any other path is refused too (direct update, even as the database owner)", async () => {
    const { ids } = await jobWithTrucks(C.Maisha, [T.KS2002A]);
    await expect(pool.query(`update public.allocation_trucks set job_file = 'SAL-ORD-2026-81002-1' where id = $1`, [ids[0]])).rejects.toThrow(/cargo of S2 Sumcor, not S2 Maisha/);
  });

  it("a file whose owner isn't mapped yet is allowed and flagged for job control only", async () => {
    const { ids } = await jobWithTrucks(C.Maisha, [T.KS2003A]);
    const r = await as(dispatcher, async (c) => (await c.query(`select public.set_job_file($1, 'SAL-ORD-2026-81003') r`, [ids[0]])).rows[0].r);
    expect(r.ok).toBe(true);
    await pool.query(`update public.allocation_trucks set job_file = 'SAL-ORD-2026-81003' where id = $1`, [ids[0]]); // committed for job control's session
    const flags = await as(jc, async (c) => (await c.query(`select flag, detail from public.allocation_flags($1, $1) where line_id = $2`, [today, ids[0]])).rows);
    expect(flags).toEqual([{ flag: "owner_not_mapped", detail: "Job File owner not mapped to a client" }]);
    expect(await asFails(dispatcher, `select * from public.allocation_flags($1, $1)`, [today])).toMatch(/Only job control/);
  });

  it("changing the client while a truck has the old owner's file is refused", async () => {
    const { job } = await jobWithTrucks(C.Maisha, [T.KS2004A], "SAL-ORD-2026-81001");
    await expect(pool.query(`update public.allocation_jobs set client_id = $1 where id = $2`, [C.Sumcor, job])).rejects.toThrow(/Clear the Job File first/);
  });
});

describe("save_allocation_plan", () => {
  it("one tap: the job's file goes on every truck, with the exact sites; logged", async () => {
    await as(dispatcher, async (c) => {
      const r = await plan(c, [{ job_type_id: jobType, client_id: C.Maisha, from_place_id: P["S2 Port"], to_place_id: P["S2 Athi River"],
        trucks: [{ truck_id: T.KS2005A }, { truck_id: T.KS2006A }],
        details: { job_file: "sal-ord-2026-81001", site_ids: [9101, 9102] } }]);
      expect(r.ok).toBe(true);
      const job = r.job_ids[0];
      expect((await line(c, job, T.KS2005A)).job_file).toBe("SAL-ORD-2026-81001");
      expect((await line(c, job, T.KS2006A)).job_file).toBe("SAL-ORD-2026-81001");
      const sites = (await c.query(`select wialon_geofence_id::int g from public.allocation_job_sites where job_id = $1 order by 1`, [job])).rows.map((x) => x.g);
      expect(sites).toEqual([9101, 9102]);
      const log = (await c.query(`select count(*)::int n from public.allocation_changes where job_id = $1 and kind = 'job_file_changed'`, [job])).rows[0].n;
      expect(log).toBe(2);
      // the sites can be changed: 9102 removed, 9103 added
      const lines = (await c.query(`select id, truck_id from public.allocation_trucks where job_id = $1 and status = 'active' order by truck_id`, [job])).rows;
      const r2 = await plan(c, [{ id: job, job_type_id: jobType, client_id: C.Maisha, from_place_id: P["S2 Port"], to_place_id: P["S2 Athi River"],
        trucks: lines.map((l) => ({ id: l.id, truck_id: l.truck_id })), details: { site_ids: [9101, 9103] } }]);
      expect(r2.ok).toBe(true);
      expect((await c.query(`select wialon_geofence_id::int g from public.allocation_job_sites where job_id = $1 order by 1`, [job])).rows.map((x) => x.g)).toEqual([9101, 9103]);
    });
  });

  it("another owner's file is refused and nothing is saved", async () => {
    await as(dispatcher, async (c) => {
      await expect(plan(c, [{ job_type_id: jobType, client_id: C.Maisha, trucks: [{ truck_id: T.KS2007A }], details: { job_file: "SAL-ORD-2026-81002-1" } }]))
        .rejects.toThrow(/cargo of S2 Sumcor/);
    });
    const { rows } = await pool.query(`select count(*)::int n from public.allocation_trucks where truck_id = $1 and date = $2`, [T.KS2007A, today]);
    expect(rows[0].n).toBe(0);
  });

  it("changing the owner clears the files that no longer fit (logged), then saves", async () => {
    await as(dispatcher, async (c) => {
      const r = await plan(c, [{ job_type_id: jobType, client_id: C.Maisha, trucks: [{ truck_id: T.KS2007A }], details: { job_file: "SAL-ORD-2026-81001" } }]);
      const job = r.job_ids[0];
      const l = await line(c, job, T.KS2007A);
      const r2 = await plan(c, [{ id: job, job_type_id: jobType, client_id: C.Sumcor, trucks: [{ id: l.id, truck_id: T.KS2007A }], details: {} }]);
      expect(r2.ok).toBe(true);
      expect((await line(c, job, T.KS2007A)).job_file).toBeNull();
      const log = (await c.query(`select detail from public.allocation_changes where job_id = $1 and detail like '%client changed%'`, [job])).rows;
      expect(log).toEqual([{ detail: "KS2007A: Job File SAL-ORD-2026-81001 → none (client changed)" }]);
    });
  });

  it("No Job File yet / Not sure: the truck can leave; flagged the same day; a file later clears it", async () => {
    await as(dispatcher, async (c) => {
      const r = await plan(c, [{ job_type_id: jobType, client_id: C.Roofings, trucks: [{ truck_id: T.KS2008A }], details: { job_file_state: "none_yet" } }]);
      expect(r.ok).toBe(true);
      const l = await line(c, r.job_ids[0], T.KS2008A);
      expect(l.job_file_state).toBe("none_yet");
      const nr = await c.query(`select public.set_job_file_state($1, 'not_sure') r`, [l.id]);
      expect(nr.rows[0].r.ok).toBe(true);
      expect((await line(c, r.job_ids[0], T.KS2008A)).job_file_state).toBe("not_sure");
    });
    // committed, for the flag (job control reads in its own session)
    const { ids } = await jobWithTrucks(C.Roofings, [T.KS2009A]);
    await pool.query(`update public.allocation_trucks set job_file_state = 'none_yet' where id = $1`, [ids[0]]);
    const flags = await as(jc, async (c) => (await c.query(`select flag, detail from public.allocation_flags($1, $1) where line_id = $2`, [today, ids[0]])).rows);
    expect(flags).toEqual([{ flag: "none_yet", detail: "No Job File yet: Finance to confirm the payer" }]);
    await pool.query(`update public.allocation_trucks set job_file = 'SAL-ORD-2026-81003' where id = $1`, [ids[0]]);
    expect((await pool.query(`select job_file_state from public.allocation_trucks where id = $1`, [ids[0]])).rows[0].job_file_state).toBeNull();
  });

  it("job_file null clears the job's files (logged) and can set a reason; leaving it out keeps mixed files", async () => {
    await as(dispatcher, async (c) => {
      const r = await plan(c, [{ job_type_id: jobType, client_id: C.Maisha, trucks: [{ truck_id: T.KS2001A }, { truck_id: T.KS2002A }],
        details: { job_file: "SAL-ORD-2026-81001" } }]);
      const job = r.job_ids[0];
      const lines = (await c.query(`select id, truck_id from public.allocation_trucks where job_id = $1 and status = 'active' order by truck_id`, [job])).rows;
      const base = { id: job, job_type_id: jobType, client_id: C.Maisha, trucks: lines.map((l) => ({ id: l.id, truck_id: l.truck_id })) };
      // one truck on another Maisha file, then a save that leaves the key out keeps both
      await c.query(`update public.allocation_trucks set job_file = 'SAL-ORD-2026-81005' where id = $1`, [lines[1].id]);
      expect((await plan(c, [{ ...base, details: { site_ids: [] } }])).ok).toBe(true);
      const files = async () => (await c.query(`select job_file, job_file_state from public.allocation_trucks where job_id = $1 and status = 'active' order by truck_id`, [job])).rows;
      expect((await files()).map((x) => x.job_file).sort()).toEqual(["SAL-ORD-2026-81001", "SAL-ORD-2026-81005"]);
      expect((await plan(c, [{ ...base, details: { job_file: null, job_file_state: "not_sure" } }])).ok).toBe(true);
      expect(await files()).toEqual([{ job_file: null, job_file_state: "not_sure" }, { job_file: null, job_file_state: "not_sure" }]);
      const log = (await c.query(`select count(*)::int n from public.allocation_changes where job_id = $1 and detail like '%→ none'`, [job])).rows[0].n;
      expect(log).toBe(2);
      expect((await plan(c, [{ ...base, details: { job_file_state: null } }])).ok).toBe(true);
      expect(await files()).toEqual([{ job_file: null, job_file_state: null }, { job_file: null, job_file_state: null }]);
    });
  });

  it("Client not known needs the route and who gave the instruction", async () => {
    await as(dispatcher, async (c) => {
      await expect(plan(c, [{ job_type_id: jobType, from_place_id: P["S2 Port"], to_place_id: P["S2 Athi River"], trucks: [{ truck_id: T.KS2010A }],
        details: { client_unknown: true, instruction_by: "" } }])).rejects.toThrow(/who gave the instruction/);
    });
    await as(dispatcher, async (c) => {
      await expect(plan(c, [{ job_type_id: jobType, trucks: [{ truck_id: T.KS2010A }], details: { client_unknown: true, instruction_by: "Ops manager" } }]))
        .rejects.toThrow(/client_unknown_check/);
    });
    await as(dispatcher, async (c) => {
      const r = await plan(c, [{ job_type_id: jobType, from_place_id: P["S2 Port"], to_place_id: P["S2 Athi River"], trucks: [{ truck_id: T.KS2010A }],
        details: { client_unknown: true, instruction_by: "Ops manager by phone" } }]);
      expect(r.ok).toBe(true);
      const j = (await c.query(`select client_unknown, instruction_by from public.allocation_jobs where id = $1`, [r.job_ids[0]])).rows[0];
      expect(j).toEqual({ client_unknown: true, instruction_by: "Ops manager by phone" });
      // choosing the client later clears the flag
      await c.query(`update public.allocation_jobs set client_id = $1 where id = $2`, [C.Roofings, r.job_ids[0]]);
      expect((await c.query(`select client_unknown, instruction_by from public.allocation_jobs where id = $1`, [r.job_ids[0]])).rows[0])
        .toEqual({ client_unknown: false, instruction_by: null });
    });
  });

  it("a job without details saves exactly as before", async () => {
    await as(dispatcher, async (c) => {
      const r = await plan(c, [{ job_type_id: jobType, client_id: C.Roofings, trucks: [{ truck_id: T.KS2010A }] }]);
      expect(r.ok).toBe(true);
      expect(await line(c, r.job_ids[0], T.KS2010A)).toMatchObject({ job_file: null, job_file_state: null });
    });
  });

  it("a dispatcher of another base can't save, and a cancelled job raises no flag", async () => {
    await as(otherBase, async (c) => {
      const r = await plan(c, [{ job_type_id: jobType, client_id: C.Roofings, trucks: [{ truck_id: T.KS2010A }], details: { job_file_state: "none_yet" } }]);
      expect(r).toMatchObject({ ok: false });
    });
    const { job, ids } = await jobWithTrucks(C.Roofings, [T.KS2010A]);
    await pool.query(`update public.allocation_trucks set job_file_state = 'not_sure' where id = $1`, [ids[0]]);
    await pool.query(`update public.allocation_jobs set status_id = (select id from public.statuses where name = 'Cancelled') where id = $1`, [job]);
    const flags = await as(jc, async (c) => (await c.query(`select * from public.allocation_flags($1, $1) where line_id = $2`, [today, ids[0]])).rows);
    expect(flags).toEqual([]);
    await pool.query(`delete from public.allocation_jobs where id = $1`, [job]);
  });
});

describe("a truck added to a job takes its Job File", () => {
  it("when every truck on the job has the same file; not when they differ", async () => {
    const { job } = await jobWithTrucks(C.Maisha, [T.KS2005A, T.KS2006A], "SAL-ORD-2026-81001");
    const added = (await pool.query(`insert into public.allocation_trucks (job_id, date, base_id, truck_id) values ($1, $2, 'mombasa', $3) returning job_file`, [job, today, T.KS2007A])).rows[0];
    expect(added.job_file).toBe("SAL-ORD-2026-81001");
    await pool.query(`update public.allocation_trucks set job_file = 'SAL-ORD-2026-81005' where job_id = $1 and truck_id = $2`, [job, T.KS2006A]);
    const mixed = (await pool.query(`insert into public.allocation_trucks (job_id, date, base_id, truck_id) values ($1, $2, 'mombasa', $3) returning job_file`, [job, today, T.KS2008A])).rows[0];
    expect(mixed.job_file).toBeNull();
    await pool.query(`delete from public.allocation_jobs where id = $1`, [job]);
  });
});

describe("Job File search (one box)", () => {
  const find = (who: string, q: string, client: string | null = null) =>
    as(who, async (c) => (await c.query(`select name, payer, owner_names, containers, used_days from public.job_file_find($1, $2)`, [q, client])).rows);

  it("whose cargo: only that owner's open files, matched on consignee or customer; payer beside each", async () => {
    const rows = await find(dispatcher, "", C.Maisha);
    expect(rows.map((r) => r.name).sort()).toEqual(["SAL-ORD-2026-81001", "SAL-ORD-2026-81005"]);
    expect(rows.every((r) => r.payer === "S2 Autoports AC" && r.owner_names === "S2 Maisha")).toBe(true);
  });

  it("by container, BL, description (SHAMCOR) and owner name; amended files show their newest version only", async () => {
    expect((await find(dispatcher, "msku7654")).map((r) => r.name)).toEqual(["SAL-ORD-2026-81001"]);
    expect((await find(dispatcher, "BLS2003")).map((r) => r.name)).toEqual(["SAL-ORD-2026-81003"]);
    expect((await find(dispatcher, "shamcor")).map((r) => r.name)).toEqual(["SAL-ORD-2026-81002-1"]);
    expect((await find(dispatcher, "S2 Sumcor")).map((r) => r.name)).toEqual(["SAL-ORD-2026-81002-1"]);
  });

  it("files used in the last 30 days come first; finished files are left out", async () => {
    const { job } = await jobWithTrucks(C.Maisha, [T.KS2009A], "SAL-ORD-2026-81001");
    const rows = await find(dispatcher, "S2 Maisha");
    expect(rows.map((r) => r.name)).toEqual(["SAL-ORD-2026-81001", "SAL-ORD-2026-81005"]);
    expect(rows[0].used_days).toBe(1);
    expect(rows.some((r) => r.name === "SAL-ORD-2026-81004")).toBe(false);
    await pool.query(`delete from public.allocation_jobs where id = $1`, [job]);
  });

  it("owners' open files are counted; a clerk can't search", async () => {
    const counts = await as(dispatcher, async (c) => (await c.query(`select open_files from public.owner_open_files() where client_id = $1`, [C.Maisha])).rows);
    expect(counts).toEqual([{ open_files: 2 }]);
    expect(await asFails(clerk, `select * from public.job_file_find('S2')`)).toMatch(/can't choose Job Files/);
  });
});

describe("delivery notes and trips at allocation", () => {
  it("only the Job File's notes, this truck's first; cancelled, finished and linked ones hidden; Show all says why", async () => {
    await pool.query(`insert into public.ethos_delivery_notes (name, docstatus, status, so_name, plate, truck_id, posting_date, slip_refs) values
      ('MAT-DN-2026-81001', 1, 'To Bill', 'SAL-ORD-2026-81001', 'KS2001A', $1, $3, '4501'),
      ('MAT-DN-2026-81002', 1, 'To Bill', 'SAL-ORD-2026-81001', 'KS2002A', $2, $3, '4502'),
      ('MAT-DN-2026-81003', 2, 'Cancelled', 'SAL-ORD-2026-81001', 'KS2001A', $1, $3, '4503'),
      ('MAT-DN-2026-81004', 1, 'Completed', 'SAL-ORD-2026-81001', 'KS2001A', $1, $3, '4504'),
      ('MAT-DN-2026-81005', 1, 'To Bill', 'SAL-ORD-2026-81005', 'KS2001A', $1, $3, '4505')`, [T.KS2001A, T.KS2002A, today]);
    await pool.query(`insert into public.ethos_delivery_trips (name, docstatus, status, so_name, plate, truck_id, departure_time, slip_ref) values
      ('MAT-DT-2026-81001', 1, 'Scheduled', 'SAL-ORD-2026-81001', 'KS2001A', $1, ($2::date + time '23:30') at time zone 'Africa/Nairobi', '4501')`, [T.KS2001A, today]);
    const { ids } = await jobWithTrucks(C.Maisha, [T.KS2001A, T.KS2002A], "SAL-ORD-2026-81001");
    const opts = (who: string, lineId: string, all = false) =>
      as(who, async (c) => (await c.query(`select kind, name, this_truck, day::text, status, hidden_reason from public.line_note_options($1, $2)`, [lineId, all])).rows);
    const shown = await opts(dispatcher, ids[0]);
    expect(shown.map((r) => r.name)).toEqual(["MAT-DN-2026-81001", "MAT-DT-2026-81001", "MAT-DN-2026-81002"]);
    expect(shown[1]).toMatchObject({ kind: "trip", day: today, status: "Submitted" }); // 23:30 in Nairobi is still today
    const all = await opts(dispatcher, ids[0], true);
    expect(all.find((r) => r.name === "MAT-DN-2026-81003")?.hidden_reason).toBe("Cancelled in Ethos");
    expect(all.find((r) => r.name === "MAT-DN-2026-81004")?.hidden_reason).toBe("Finished");
    expect(all.some((r) => r.name === "MAT-DN-2026-81005")).toBe(false);

    // pick on the first truck: the second truck sees it as already linked
    expect((await as(dispatcher, async (c) => {
      const r = (await c.query(`select public.set_note_pick($1, 'note', 'MAT-DN-2026-81001', true) r`, [ids[0]])).rows[0].r;
      const other = (await c.query(`select hidden_reason from public.line_note_options($1, true) where name = 'MAT-DN-2026-81001'`, [ids[1]])).rows[0];
      const twice = (await c.query(`select public.set_note_pick($1, 'note', 'MAT-DN-2026-81001', true) r`, [ids[1]])).rows[0].r;
      const cancelled = (await c.query(`select public.set_note_pick($1, 'note', 'MAT-DN-2026-81003', true) r`, [ids[0]])).rows[0].r;
      const otherFile = (await c.query(`select public.set_note_pick($1, 'note', 'MAT-DN-2026-81005', true) r`, [ids[0]])).rows[0].r;
      return { r, other, twice, cancelled, otherFile };
    }))).toEqual({
      r: { ok: true },
      other: { hidden_reason: `Already on KS2001A ${today.slice(8, 10)}/${today.slice(5, 7)}` },
      twice: { ok: false, error: `MAT-DN-2026-81001 is already on KS2001A ${today.slice(8, 10)}/${today.slice(5, 7)}.` },
      cancelled: { ok: false, error: "MAT-DN-2026-81003 is not an active note or trip of this truck's Job File." },
      otherFile: { ok: false, error: "MAT-DN-2026-81005 is not an active note or trip of this truck's Job File." },
    });
  });

  it("dispatchers see notes only through the allocation, never invoices or billing; another base can't pick", async () => {
    const { ids } = await jobWithTrucks(C.Maisha, [T.KS2003A], "SAL-ORD-2026-81001");
    const direct = await as(dispatcher, async (c) => ({
      notes: (await c.query(`select count(*)::int n from public.ethos_delivery_notes`)).rows[0].n,
      orders: (await c.query(`select count(*)::int n from public.ethos_sales_orders`)).rows[0].n,
      invoices: (await c.query(`select count(*)::int n from public.ethos_sales_invoices`)).rows[0].n,
    }));
    expect(direct).toEqual({ notes: 0, orders: 0, invoices: 0 });
    const cols = (await pool.query(`select string_agg(p, ',') s from unnest((select proargnames from pg_proc where proname = 'line_note_options')) p`)).rows[0].s;
    expect(cols).not.toMatch(/bill|invoice|per_/);
    const r = await as(otherBase, async (c) => (await c.query(`select public.set_note_pick($1, 'note', 'MAT-DN-2026-81002', true) r`, [ids[0]])).rows[0].r);
    expect(r).toMatchObject({ ok: false });
  });
});

describe("a different Job File drops the truck's picked notes", () => {
  it("an amended version of the same file keeps them; another file drops them (audited)", async () => {
    await pool.query(`insert into public.ethos_delivery_notes (name, docstatus, status, so_name, plate, truck_id, posting_date) values
      ('MAT-DN-2026-81010', 1, 'To Bill', 'SAL-ORD-2026-81002-1', 'KS2007A', $1, $2)
      on conflict (name) do nothing`, [T.KS2007A, today]);
    const { ids } = await jobWithTrucks(C.Sumcor, [T.KS2007A], "SAL-ORD-2026-81002");
    const picks = async () => (await pool.query(`select count(*)::int n from public.allocation_note_picks where line_id = $1`, [ids[0]])).rows[0].n;
    const r = await as(dispatcher, async (c) => (await c.query(`select public.set_note_pick($1, 'note', 'MAT-DN-2026-81010', true) r`, [ids[0]])).rows[0].r);
    expect(r).toEqual({ ok: true });
    await pool.query(`insert into public.allocation_note_picks (line_id, kind, ethos_name) values ($1, 'note', 'MAT-DN-2026-81010')`, [ids[0]]);
    await pool.query(`update public.allocation_trucks set job_file = 'SAL-ORD-2026-81002-1' where id = $1`, [ids[0]]);
    expect(await picks()).toBe(1);
    await pool.query(`update public.allocation_trucks set job_file = null, job_file_state = 'not_sure' where id = $1`, [ids[0]]);
    expect(await picks()).toBe(0);
  });
});

describe("Save as usual", () => {
  it("sets the truck's usual driver / trailer only where none is saved; a clerk can't", async () => {
    const d1 = (await pool.query(`insert into public.drivers (full_name) values ('S2 DRIVER USUAL A') returning id`)).rows[0].id;
    const d2 = (await pool.query(`insert into public.drivers (full_name) values ('S2 DRIVER USUAL B') returning id`)).rows[0].id;
    const t1 = (await pool.query(`insert into public.trailers (plate) values ('ZS2101') returning id`)).rows[0].id;
    await pool.query(`update public.trucks set usual_driver_id = $1, usual_trailer_id = null where id = $2`, [d1, T.KS2008A]);
    const r = await as(dispatcher, async (c) => (await c.query(`select public.set_usual_crew($1, $2, $3) r`, [T.KS2008A, d2, t1])).rows[0].r);
    expect(r).toEqual({ ok: true, set: ["trailer"] });
    expect(await asFails(clerk, `select public.set_usual_crew($1, $2, null)`, [T.KS2009A, d2])).toMatch(/can't change allocations/);
    await pool.query(`update public.trucks set usual_driver_id = $1, usual_trailer_id = $2 where id = $3`, [d1, t1, T.KS2008A]); // as() rolled back
    const k = (await pool.query(`select usual_driver_id, usual_trailer_id from public.trucks where id = $1`, [T.KS2008A])).rows[0];
    expect(k).toEqual({ usual_driver_id: d1, usual_trailer_id: t1 });
  });
});

describe("driver and trailer suggestions", () => {
  it("the usual ones first, else the latest Ethos trip's (through the Ethos links)", async () => {
    const drv = (await pool.query(`insert into public.drivers (full_name) values ('S2 DRIVER ONE') returning id`)).rows[0].id;
    const trl = (await pool.query(`insert into public.trailers (plate) values ('ZS2001') returning id`)).rows[0].id;
    await pool.query(`insert into public.driver_ethos_ids (source_system, driver_id, ethos_id) values ($1, $2, 'HR-DRI-2026-81001')`, [S, drv]);
    await pool.query(`insert into public.trailer_ethos_ids (source_system, trailer_id, ethos_id) values ($1, $2, 'ZS2001')`, [S, trl]);
    await pool.query(`insert into public.ethos_delivery_trips (name, docstatus, status, so_name, plate, truck_id, driver, trailer, departure_time) values
      ('MAT-DT-2026-81002', 1, 'Completed', 'SAL-ORD-2026-81001', 'KS2004A', $1, 'HR-DRI-2026-81001', 'ZS2001', now() - interval '2 days'),
      ('MAT-DT-2026-81003', 2, 'Cancelled', 'SAL-ORD-2026-81001', 'KS2004A', $1, 'HR-DRI-2026-89999', 'ZS2999', now() - interval '1 day')`, [T.KS2004A]);
    const s = await as(dispatcher, async (c) => (await c.query(`select truck_id, driver_id, driver_from, trailer_id, trailer_from, trip_name from public.truck_crew_suggestions($1)`, [[T.KS2004A, T.KS2005A]])).rows);
    expect(s.find((r) => r.truck_id === T.KS2004A)).toEqual({ truck_id: T.KS2004A, driver_id: drv, driver_from: "ethos", trailer_id: trl, trailer_from: "ethos", trip_name: "MAT-DT-2026-81002" });
    expect(s.find((r) => r.truck_id === T.KS2005A)).toMatchObject({ driver_id: null, driver_from: null });
    await pool.query(`update public.trucks set usual_driver_id = $1 where id = $2`, [drv, T.KS2005A]);
    const u = await as(dispatcher, async (c) => (await c.query(`select driver_from from public.truck_crew_suggestions($1)`, [[T.KS2005A]])).rows[0]);
    expect(u.driver_from).toBe("usual");
  });
});

describe("audit and access on the new tables", () => {
  it("job sites and note picks are audited; another base can't add sites", async () => {
    const { job } = await jobWithTrucks(C.Roofings, [T.KS2006A]);
    await pool.query(`insert into public.allocation_job_sites (job_id, wialon_geofence_id) values ($1, 9199)`, [job]);
    const a = (await pool.query(`select count(*)::int n from public.audit_log where table_name = 'allocation_job_sites' and new_data->>'job_id' = $1`, [job])).rows[0].n;
    expect(a).toBe(1);
    expect(await asFails(otherBase, `insert into public.allocation_job_sites (job_id, wialon_geofence_id) values ($1, 9198)`, [job])).toMatch(/row-level security/);
    const trg = (await pool.query(`select count(*)::int n from pg_trigger where tgname = 'audit' and tgrelid in ('public.allocation_job_sites'::regclass, 'public.allocation_note_picks'::regclass)`)).rows[0].n;
    expect(trg).toBe(2);
    await pool.query(`delete from public.allocation_jobs where id = $1`, [job]);
  });
});
