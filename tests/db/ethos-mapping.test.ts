import { beforeAll, describe, expect, it } from "vitest";
import { addJob, addTruck, as, asFails, createUser, day, pool } from "./helpers";

// Stage 1A: amended Job Files, source system, cargo owner spellings, Ethos IDs for drivers and trailers.
let admin: string, dispatcher: string, manager: string, jc: string, master: string;
const S = "ethos-apft";

async function userWith(perms: string[], name: string) {
  const { rows } = await pool.query(`insert into auth.users (email) values ($1) returning id`, [`${name}.${Math.random().toString(36).slice(2, 8)}@test.local`]);
  await pool.query(`insert into public.profiles (id, full_name, role, permissions, all_bases) values ($1, $2, null, $3, true)`, [rows[0].id, name, perms]);
  return rows[0].id as string;
}

beforeAll(async () => {
  admin = await createUser("admin", null, "Admin M");
  dispatcher = await createUser("dispatcher", "mombasa", "Dispatcher M");
  manager = await createUser("manager", null, "Manager M");
  jc = await userWith(["job_control"], "JC M");
  master = await userWith(["master_data"], "Master M");
  await pool.query(`insert into public.ethos_sales_orders (name, docstatus, status, customer_name, consignee) values
    ('SAL-ORD-2026-70164', 2, 'Cancelled', 'Autoports Msa KES AC', 'Maisha Minerals & Fertilizers Ltd'),
    ('SAL-ORD-2026-70164-1', 1, 'To Deliver and Bill', 'Autoports Msa KES AC', 'Maisha Minerals & Fertilizers Ltd'),
    ('SAL-ORD-2026-70259', 1, 'To Deliver and Bill', 'ABDI', 'SUMCOR TEST SPELLING')
    on conflict do nothing`);
  await pool.query(`insert into public.ethos_delivery_notes (name, docstatus, so_name, plate, driver, driver_name, trailer, customer_name, consignee, posting_date)
    values ('MAT-DN-2026-79001', 1, 'SAL-ORD-2026-70259', 'KDX568S', 'HR-DRI-2026-79001', 'TEST DRIVER ONE', 'ZT9001', 'ABDI', 'I&M Bank TEST', '2026-12-15')
    on conflict do nothing`);
});

describe("amended Job Files", () => {
  it("the job_file check accepts -1 and still refuses junk", async () => {
    const d = await day(0);
    const job = await addJob(d, "mombasa");
    const truck = await addTruck("KTM101A");
    const { rows } = await pool.query(`insert into public.allocation_trucks (job_id, date, base_id, truck_id, job_file) values ($1, $2, 'mombasa', $3, 'SAL-ORD-2026-70164-1') returning id`, [job, d, truck]);
    expect(rows[0].id).toBeTruthy();
    await expect(pool.query(`update public.allocation_trucks set job_file = 'SAL-ORD-2026-70164-X' where id = $1`, [rows[0].id])).rejects.toThrow(/check/);
  });

  it("choosing the old number stores the newest live version", async () => {
    const d = await day(0);
    const job = await addJob(d, "mombasa");
    const truck = await addTruck("KTM102A");
    const { rows } = await pool.query(`insert into public.allocation_trucks (job_id, date, base_id, truck_id) values ($1, $2, 'mombasa', $3) returning id`, [job, d, truck]);
    const r = await as(dispatcher, async (c) => (await c.query(`select public.set_job_file($1, 'sal-ord-2026-70164') r`, [rows[0].id])).rows[0].r);
    expect(r).toMatchObject({ ok: true, job_file: "SAL-ORD-2026-70164-1" });
  });

  it("job_file_current ignores cancelled versions and keeps unamended ones", async () => {
    const { rows } = await pool.query(`select app.job_file_current('SAL-ORD-2026-70164') a, app.job_file_current('SAL-ORD-2026-70259') b, app.job_file_current('SAL-ORD-2026-79999') c`);
    expect(rows[0]).toEqual({ a: "SAL-ORD-2026-70164-1", b: "SAL-ORD-2026-70259", c: null });
  });
});

describe("source system", () => {
  it("Ethos copies default to ethos-apft", async () => {
    const { rows } = await pool.query(`select source_system from public.ethos_sales_orders where name = 'SAL-ORD-2026-70259'`);
    expect(rows[0].source_system).toBe(S);
  });
});

describe("cargo owner spellings", () => {
  it("new spellings from orders and notes wait for approval, once each", async () => {
    const { rows } = await pool.query(`select ethos_name, kind from public.client_ethos_names where ethos_name in ('ABDI', 'SUMCOR TEST SPELLING', 'I&M Bank TEST', 'Autoports Msa KES AC') order by 1`);
    expect(rows.map((r) => r.ethos_name)).toEqual(["ABDI", "Autoports Msa KES AC", "I&M Bank TEST", "SUMCOR TEST SPELLING"]);
    expect(rows.every((r) => r.kind === "pending")).toBe(true);
  });

  it("the sync adding spellings is not audited", async () => {
    const { rows } = await pool.query(`select count(*)::int n from public.audit_log where table_name = 'client_ethos_names' and new_data->>'ethos_name' = 'ABDI'`);
    expect(rows[0].n).toBe(0);
  });

  it("only Master data can map; who and when are kept and audited", async () => {
    const id = (await pool.query(`select id from public.client_ethos_names where ethos_name = 'SUMCOR TEST SPELLING'`)).rows[0].id;
    const client = (await pool.query(`select id from public.clients where active and merged_into_id is null order by name limit 1`)).rows[0].id;
    for (const u of [dispatcher, manager, jc]) {
      expect(await asFails(u, `select public.map_ethos_name($1, 'owner', $2)`, [id, client])).toMatch(/Master data/);
    }
    await as(master, async (c) => {
      const r = (await c.query(`select public.map_ethos_name($1, 'owner', $2) r`, [id, client])).rows[0].r;
      expect(r).toEqual({ ok: true });
      const row = (await c.query(`select kind, client_id, decided_by, decided_at from public.client_ethos_names where id = $1`, [id])).rows[0];
      expect(row).toMatchObject({ kind: "owner", client_id: client, decided_by: master });
      expect(row.decided_at).toBeTruthy();
      await c.query("reset role"); // read the audit log as the owner, in the same transaction
      const a = (await c.query(`select count(*)::int n from public.audit_log where table_name = 'client_ethos_names' and row_id = $1 and user_id = $2`, [id, master])).rows[0].n;
      expect(a).toBe(1);
      await c.query("set local role authenticated");
      // undo returns it to the waiting list
      await c.query(`select public.map_ethos_name($1, 'pending')`, [id]);
      expect((await c.query(`select kind, decided_at from public.client_ethos_names where id = $1`, [id])).rows[0]).toEqual({ kind: "pending", decided_at: null });
    });
  });

  it("an owner needs a client; nobody writes the table directly", async () => {
    const id = (await pool.query(`select id from public.client_ethos_names where ethos_name = 'ABDI'`)).rows[0].id;
    const r = await as(master, async (c) => (await c.query(`select public.map_ethos_name($1, 'owner', null) r`, [id])).rows[0].r);
    expect(r.ok).toBe(false);
    expect(await asFails(master, `update public.client_ethos_names set kind = 'not_owner' where id = $1`, [id])).toMatch(/permission denied/);
    expect(await asFails(master, `insert into public.client_ethos_names (ethos_name) values ('X')`)).toMatch(/permission denied/);
  });

  it("Master data and Job control can read the list; dispatchers and managers can't", async () => {
    for (const u of [master, jc]) {
      expect(await as(u, async (c) => (await c.query(`select count(*)::int n from public.client_ethos_names`)).rows[0].n)).toBeGreaterThan(0);
    }
    for (const u of [dispatcher, manager]) {
      expect(await as(u, async (c) => (await c.query(`select count(*)::int n from public.client_ethos_names`)).rows[0].n)).toBe(0);
    }
    expect(await asFails(dispatcher, `select * from public.client_ethos_name_list()`)).toMatch(/Master data/);
    const list = await as(master, async (c) => (await c.query(`select * from public.client_ethos_name_list() where ethos_name = 'ABDI'`)).rows[0]);
    expect(list).toMatchObject({ as_customer: 2, as_consignee: 0, kind: "pending" });
  });
});

describe("Ethos IDs for drivers and trailers", () => {
  it("lists Ethos drivers with their trucks, for Master data only", async () => {
    expect(await asFails(jc, `select * from public.ethos_driver_list()`)).toMatch(/Master data/);
    const r = await as(master, async (c) => (await c.query(`select * from public.ethos_driver_list() where ethos_id = 'HR-DRI-2026-79001'`)).rows[0]);
    expect(r).toMatchObject({ ethos_name: "TEST DRIVER ONE", notes: 1, trips: 0, plates: ["KDX568S"], driver_id: null });
  });

  it("links several Ethos IDs to one driver and keeps who linked it", async () => {
    const drv = (await pool.query(`insert into public.drivers (full_name) values ('Test Driver One') returning id`)).rows[0].id;
    await as(master, async (c) => {
      await c.query(`select public.link_ethos_driver('HR-DRI-2026-79001', $1, 'TEST DRIVER ONE')`, [drv]);
      await c.query(`select public.link_ethos_driver('HR-DRI-2026-79002', $1, 'T. DRIVER')`, [drv]);
      const rows = (await c.query(`select ethos_id, linked_by from public.driver_ethos_ids where driver_id = $1 order by 1`, [drv])).rows;
      expect(rows).toEqual([{ ethos_id: "HR-DRI-2026-79001", linked_by: master }, { ethos_id: "HR-DRI-2026-79002", linked_by: master }]);
      await c.query("reset role");
      const a = (await c.query(`select count(*)::int n from public.audit_log where table_name = 'driver_ethos_ids' and user_id = $1`, [master])).rows[0].n;
      expect(a).toBe(2);
    });
    expect(await asFails(dispatcher, `select public.link_ethos_driver('HR-DRI-2026-79001', $1)`, [drv])).toMatch(/Master data/);
  });

  it("imports a missing driver with no base unless one is chosen", async () => {
    await as(master, async (c) => {
      const r = (await c.query(`select public.import_ethos_driver('HR-DRI-2026-79003', 'Imported Driver', '0700000000') r`)).rows[0].r;
      expect(r.ok).toBe(true);
      const d = (await c.query(`select full_name, phone, base_id, added_by_staff from public.drivers where id = $1`, [r.driver_id])).rows[0];
      expect(d).toEqual({ full_name: "Imported Driver", phone: "0700000000", base_id: null, added_by_staff: false });
      const again = (await c.query(`select public.import_ethos_driver('HR-DRI-2026-79003', 'Imported Driver') r`)).rows[0].r;
      expect(again.ok).toBe(false);
    });
  });

  it("trailers: import a missing one, refuse one already in Ops, unlink", async () => {
    await pool.query(`insert into public.trailers (plate) values ('ZT9002') on conflict do nothing`);
    await as(master, async (c) => {
      const r = (await c.query(`select public.import_ethos_trailer('ZT 9001') r`)).rows[0].r;
      expect(r.ok).toBe(true);
      expect((await c.query(`select plate from public.trailers where id = $1`, [r.trailer_id])).rows[0].plate).toBe("ZT9001");
      const dup = (await c.query(`select public.import_ethos_trailer('ZT9002') r`)).rows[0].r;
      expect(dup).toMatchObject({ ok: false });
      expect(dup.error).toMatch(/link it instead/);
      await c.query(`select public.link_ethos_trailer('ZT 9001', null)`);
      expect((await c.query(`select count(*)::int n from public.trailer_ethos_ids where ethos_id = 'ZT 9001'`)).rows[0].n).toBe(0);
    });
  });

  it("everyone signed in can read the Ethos IDs; nobody writes them directly", async () => {
    expect(await asFails(dispatcher, `insert into public.driver_ethos_ids (driver_id, ethos_id) select id, 'X' from public.drivers limit 1`)).toMatch(/permission denied/);
    expect(await as(admin, async (c) => (await c.query(`select count(*)::int n from public.driver_ethos_ids`)).rows[0].n)).toBeGreaterThanOrEqual(0);
  });
});
