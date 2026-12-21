import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addTruck, as, asFails, createUser, day, pool } from "./helpers";

// Stage 3A: one cargo owner per Job File (staff > customer > consignee), owner set by job control,
// spellings of the same company follow each other, "add as a new client".
const S = "ethos-apft";
let dispatcher: string, jc: string, master: string, today: string, jobType: string;
const C: Record<string, string> = {};
const FILES = ["SAL-ORD-2026-83001", "SAL-ORD-2026-83002", "SAL-ORD-2026-83003", "SAL-ORD-2026-83004", "SAL-ORD-2026-83004-1", "SAL-ORD-2026-83005"];

async function userWith(perms: string[], name: string) {
  const { rows } = await pool.query(`insert into auth.users (email) values ($1) returning id`, [`${name}.${Math.random().toString(36).slice(2, 8)}@test.local`]);
  await pool.query(`insert into public.profiles (id, full_name, role, permissions, all_bases) values ($1, $2, null, $3, true)`, [rows[0].id, name, perms]);
  return rows[0].id as string;
}
async function decide(name: string, client: string | null) {
  await pool.query(
    `insert into public.client_ethos_names (source_system, ethos_name, kind, client_id, decided_at) values ($1, $2, $3, $4, now())
     on conflict (source_system, ethos_name) do update set kind = excluded.kind, client_id = excluded.client_id, decided_at = now(), auto_from = null`,
    [S, name, client ? "owner" : "not_owner", client]);
}
// a decision that stays (as() always rolls back), made with this person's login
async function committed(user: string, sql: string, params: unknown[]) {
  const c = await pool.connect();
  try {
    await c.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ sub: user, role: "authenticated" })]);
    return (await c.query(sql, params)).rows;
  } finally {
    await c.query(`select set_config('request.jwt.claims', '', false)`);
    c.release();
  }
}
const owners = async (file: string) => (await pool.query(`select app.file_owner_clients($1) o`, [file])).rows[0].o as string[];
const nameRow = async (n: string) => (await pool.query(`select * from public.client_ethos_names where source_system = $1 and ethos_name = $2`, [S, n])).rows[0];

beforeAll(async () => {
  today = await day(0);
  dispatcher = await createUser("dispatcher", "mombasa", "Dispatcher 3A");
  jc = await userWith(["job_control"], "JC 3A");
  master = await userWith(["master_data"], "Master 3A");
  jobType = (await pool.query(`select id from public.job_types order by name limit 1`)).rows[0].id;
  for (const n of ["Apex", "Roofings", "RVP", "KTDA", "Toa"]) C[n] = (await pool.query(`insert into public.clients (name) values ($1) returning id`, [`3A ${n}`])).rows[0].id;
  await pool.query(`insert into public.ethos_sales_orders (name, docstatus, status, customer_name, consignee, created_at) values
    ('SAL-ORD-2026-83001', 1, 'To Deliver and Bill', '3A Autoports Msa KES AC', '3A ROOFINGS LTD', now() - interval '3 days'),
    ('SAL-ORD-2026-83002', 1, 'To Deliver and Bill', '3A APEX STEEL', '3A ROOFINGS LTD', now() - interval '3 days'),
    ('SAL-ORD-2026-83003', 1, 'To Deliver and Bill', '3A RIFT VALLEY', null, now() - interval '2 days'),
    ('SAL-ORD-2026-83004', 2, 'Cancelled', '3A Alcordia Logistics', '3A Toa Corporation', now() - interval '9 days'),
    ('SAL-ORD-2026-83004-1', 1, 'To Deliver', '3A Alcordia Logistics', '3A Toa Corporation', now() - interval '8 days'),
    ('SAL-ORD-2026-83005', 1, 'To Deliver', '3A Nobody Yet', '3A Unknown Receiver', now() - interval '1 days')`);
  await decide("3A Autoports Msa KES AC", null);
  await decide("3A ROOFINGS LTD", C.Roofings);
  await decide("3A APEX STEEL", C.Apex);
  await decide("3A RIFT VALLEY", C.RVP);
  await decide("3A Alcordia Logistics", null);
  await decide("3A Toa Corporation", C.Toa);
});

afterAll(async () => {
  await pool.query(`delete from public.allocation_jobs where id in (select job_id from public.allocation_trucks where job_file like 'SAL-ORD-2026-830%')`);
  await pool.query(`delete from public.job_file_owners where job_file like 'SAL-ORD-2026-830%'`);
  await pool.query(`delete from public.ethos_sales_orders where name = any($1)`, [FILES]);
  await pool.query(`update public.client_ethos_names set auto_from = null where ethos_name like '3A %'`);
  await pool.query(`delete from public.client_ethos_names where ethos_name like '3A %'`);
  await pool.query(`delete from public.clients where name like '3A %'`);
});

describe("one cargo owner per Job File", () => {
  it("own account pays: the consignee is the owner", async () => {
    expect(await owners("SAL-ORD-2026-83001")).toEqual([C.Roofings]);
  });
  it("a client pays: the customer is the owner, never two owners", async () => {
    expect(await owners("SAL-ORD-2026-83002")).toEqual([C.Apex]);
  });
  it("no consignee: the customer", async () => {
    expect(await owners("SAL-ORD-2026-83003")).toEqual([C.RVP]);
  });
  it("agent pays: the consignee, also for the amended file", async () => {
    expect(await owners("SAL-ORD-2026-83004-1")).toEqual([C.Toa]);
  });
  it("nothing linked: not known", async () => {
    expect(await owners("SAL-ORD-2026-83005")).toEqual([]);
  });
});

describe("job control sets the owner of one file", () => {
  it("dispatchers and master data can't; job control can, with who and why; amendments share it", async () => {
    expect(await asFails(dispatcher, `select public.set_job_file_owner('SAL-ORD-2026-83002', $1, 'x')`, [C.Roofings])).toMatch(/Only job control/);
    expect(await asFails(master, `select public.set_job_file_owner('SAL-ORD-2026-83002', $1, 'x')`, [C.Roofings])).toMatch(/Only job control/);
    const r = await as(jc, async (c) => {
      const a = (await c.query(`select public.set_job_file_owner('SAL-ORD-2026-83002', $1, 'Apex pays for Roofings cargo') r`, [C.Roofings])).rows[0].r;
      const o = (await c.query(`select app.file_owner_clients('SAL-ORD-2026-83002') o`)).rows[0].o;
      const b = (await c.query(`select public.set_job_file_owner('SAL-ORD-2026-83004-1', $1, null) r`, [C.KTDA])).rows[0].r;
      const row = (await c.query(`select job_file, reason, set_by from public.job_file_owners where job_file = 'SAL-ORD-2026-83004'`)).rows[0];
      const o4 = (await c.query(`select app.file_owner_clients('SAL-ORD-2026-83004-1') o`)).rows[0].o;
      const list = (await c.query(`select name, owner_name, owner_from, rule_owner_name, state, set_by_name, reason from public.job_file_owner_list() where name like 'SAL-ORD-2026-830%' order by name`)).rows;
      const cleared = (await c.query(`select public.set_job_file_owner('SAL-ORD-2026-83002', null) r`)).rows[0].r;
      const back = (await c.query(`select app.file_owner_clients('SAL-ORD-2026-83002') o`)).rows[0].o;
      await c.query(`reset role`);
      const audit = (await c.query(`select count(*)::int n from public.audit_log where table_name = 'job_file_owners'
                                                and coalesce(new_data, old_data) ->> 'job_file' like 'SAL-ORD-2026-830%'`)).rows[0].n;
      return { a, o, b, row, o4, list, cleared, back, audit };
    });
    expect(r.a).toEqual({ ok: true });
    expect(r.o).toEqual([C.Roofings]);
    expect(r.b).toEqual({ ok: true });
    expect(r.row).toMatchObject({ job_file: "SAL-ORD-2026-83004", reason: null, set_by: jc });
    expect(r.o4).toEqual([C.KTDA]);
    const byName = Object.fromEntries(r.list.map((x: { name: string }) => [x.name, x]));
    expect(byName["SAL-ORD-2026-83002"]).toMatchObject({ owner_name: "3A Roofings", owner_from: "staff", rule_owner_name: "3A Apex", state: "set_by_staff", set_by_name: "JC 3A" });
    expect(byName["SAL-ORD-2026-83001"]).toMatchObject({ owner_name: "3A Roofings", owner_from: "consignee", state: "ok" });
    expect(byName["SAL-ORD-2026-83005"]).toMatchObject({ owner_name: null, state: "not_known" });
    expect(byName["SAL-ORD-2026-83004"]).toBeUndefined(); // only the newest version is listed
    expect(r.cleared).toEqual({ ok: true });
    expect(r.back).toEqual([C.Apex]);
    expect(r.audit).toBe(3); // two set, one cleared
  });

  it("the list flags customer and consignee of different clients, and trucks allocated to another client", async () => {
    const truck = await addTruck("K3A001A");
    const job = (await pool.query(`insert into public.allocation_jobs (date, base_id, client_id, job_type_id) values ($1, 'mombasa', $2, $3) returning id`, [today, C.RVP, jobType])).rows[0].id;
    // the database refuses another owner's file, so the line is written as it was before Stage 3A
    await pool.query(`alter table public.allocation_trucks disable trigger user`);
    await pool.query(`insert into public.allocation_trucks (job_id, date, base_id, truck_id, job_file) values ($1, $2, 'mombasa', $3, 'SAL-ORD-2026-83001')`, [job, today, truck]);
    await pool.query(`alter table public.allocation_trucks enable trigger user`);
    const list = await as(jc, async (c) => (await c.query(`select name, state, other_name, allocated_to from public.job_file_owner_list() where name like 'SAL-ORD-2026-830%'`)).rows);
    const byName = Object.fromEntries(list.map((x: { name: string }) => [x.name, x]));
    expect(byName["SAL-ORD-2026-83002"]).toMatchObject({ state: "check", other_name: "3A Roofings" });
    expect(byName["SAL-ORD-2026-83001"]).toMatchObject({ state: "check", allocated_to: "3A RVP" });
    expect(await asFails(dispatcher, `select * from public.job_file_owner_list()`)).toMatch(/Only job control/);
    expect(await asFails(master, `select * from public.job_file_owner_list()`)).toMatch(/Only job control/);
    await pool.query(`delete from public.allocation_jobs where id = $1`, [job]);
    await pool.query(`delete from public.trucks where id = $1`, [truck]);
  });

  it("a dispatcher can't read the owners table directly", async () => {
    const n = await as(dispatcher, async (c) => (await c.query(`select count(*)::int n from public.job_file_owners`)).rows[0].n);
    expect(n).toBe(0);
  });
});

describe("spellings of the same company follow each other", () => {
  it("the base key drops only Ethos account endings", async () => {
    const { rows } = await pool.query(`select app.name_base_key(x) k from unnest(array['KTDA - 1','AGL Kenya USD','Alcordia Logistics - USD','Autoports Msa KES AC','Autoports Msa USD AC','MIDGULF FERTILIZERS LIMITED -2 MILE','Pembe Flour Mills Ltd - 1']) x`);
    expect(rows.map((r) => r.k)).toEqual(["KTDA", "AGLKENYA", "ALCORDIALOGISTICS", "AUTOPORTSMSA", "AUTOPORTSMSA", "MIDGULFFERTILIZERSLIMITED2MILE", "PEMBEFLOURMILLSLTD"]);
  });

  it("a new '- 1' or 'USD' spelling arriving from Ethos takes the decision automatically", async () => {
    await pool.query(`insert into public.client_ethos_names (source_system, ethos_name) values ($1, '3A ROOFINGS LTD - 1'), ($1, '3A Alcordia Logistics - USD'), ($1, '3A Autoports Msa USD AC')`, [S]);
    const a = await nameRow("3A ROOFINGS LTD - 1");
    const b = await nameRow("3A Alcordia Logistics - USD");
    const src = await nameRow("3A ROOFINGS LTD");
    expect(a).toMatchObject({ kind: "owner", client_id: C.Roofings, auto_from: src.id, decided_by: null });
    expect(a.decided_at).not.toBeNull();
    expect(b).toMatchObject({ kind: "not_owner", client_id: null });
    expect(await nameRow("3A Autoports Msa USD AC")).toMatchObject({ kind: "not_owner" });
  });

  it("changing or undoing the original changes its followers; a follower can be changed on its own", async () => {
    await pool.query(`insert into public.client_ethos_names (source_system, ethos_name) values ($1, '3A Toa Corporation - 1')`, [S]);
    expect(await nameRow("3A Toa Corporation - 1")).toMatchObject({ kind: "owner", client_id: C.Toa });
    const toa = await nameRow("3A Toa Corporation");
    const r1 = await committed(master, `select public.map_ethos_name($1, 'owner', $2) r`, [toa.id, C.KTDA]);
    expect(r1[0].r).toEqual({ ok: true });
    expect(await nameRow("3A Toa Corporation - 1")).toMatchObject({ kind: "owner", client_id: C.KTDA });
    const f = await nameRow("3A Toa Corporation - 1");
    await committed(master, `select public.map_ethos_name($1, 'not_owner')`, [f.id]);
    await committed(master, `select public.map_ethos_name($1, 'pending')`, [toa.id]);
    expect(await nameRow("3A Toa Corporation - 1")).toMatchObject({ kind: "not_owner", auto_from: null, decided_by: master });
  });

  it("two different decisions for one company: a new variant waits", async () => {
    await decide("3A Split Co", C.Apex);
    await decide("3A Split Co - 2", C.Roofings);
    await pool.query(`insert into public.client_ethos_names (source_system, ethos_name) values ($1, '3A Split Co USD')`, [S]);
    expect(await nameRow("3A Split Co USD")).toMatchObject({ kind: "pending" });
  });
});

describe("add an Ethos company as a new client", () => {
  it("master data only; creates the client once and links the spelling", async () => {
    await pool.query(`insert into public.client_ethos_names (source_system, ethos_name) values ($1, '3A MIDGULF FERTILIZERS LIMITED')`, [S]);
    const row = await nameRow("3A MIDGULF FERTILIZERS LIMITED");
    expect(await asFails(dispatcher, `select public.map_ethos_name_new_client($1, '3A Midgulf')`, [row.id])).toMatch(/Master data/);
    const r = await as(master, async (c) => {
      const a = (await c.query(`select public.map_ethos_name_new_client($1, '  3A   Midgulf ') r`, [row.id])).rows[0].r;
      const again = (await c.query(`select public.map_ethos_name_new_client($1, '3A MIDGULF') r`, [row.id])).rows[0].r;
      const n = (await c.query(`select kind, client_id from public.client_ethos_names where id = $1`, [row.id])).rows[0];
      const cl = (await c.query(`select name, created_by from public.clients where id = $1`, [a.client_id])).rows[0];
      return { a, again, n, cl };
    });
    expect(r.a).toMatchObject({ ok: true, new_client: true });
    expect(r.again).toMatchObject({ ok: true, new_client: false, client_id: r.a.client_id });
    expect(r.n).toEqual({ kind: "owner", client_id: r.a.client_id });
    expect(r.cl).toEqual({ name: "3A Midgulf", created_by: master });
  });
});
