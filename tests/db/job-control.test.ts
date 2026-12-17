import type { PoolClient } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { addJob, addTruck, as, asFails, createUser, pool, today } from "./helpers";

// Job control: the job_control permission, the Ethos copies, Job Files on allocated trucks,
// and the GPS stops/trips the "job started" rule uses.
let issa: string, admin: string, dispatcher: string, manager: string;
let truck: string, truck2: string, job: string, line1: string, line2: string;

async function custom(name: string, permissions: string[]): Promise<string> {
  const { rows } = await pool.query(`insert into auth.users (email) values ($1) returning id`, [`${name}.${Math.random().toString(36).slice(2, 8)}@test.local`]);
  await pool.query(`insert into public.profiles (id, full_name, role, permissions, all_bases) values ($1, $2, null, $3, true)`, [rows[0].id, name, permissions]);
  return rows[0].id;
}

async function asService<R>(fn: (c: PoolClient) => Promise<R>): Promise<R> {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("set local role service_role");
    return await fn(c);
  } finally {
    await c.query("rollback").catch(() => {});
    c.release();
  }
}

const orders = [
  { name: "SAL-ORD-2026-00255", docstatus: 1, status: "To Deliver and Bill", customer_name: "Bamburi Cement", consignee: "BAMBURI",
    bl_number: "MEDU1234", job_location: "Mombasa", created_at: "2026-12-10T09:00:00+03:00",
    items: [{ idx: 1, item_code: "CEM", qty: 100, uom: "Ton", delivered_qty: 40 }] },
  { name: "SAL-ORD-2026-00193", docstatus: 1, status: "Completed", customer_name: "Old Co" },
  { name: "SAL-ORD-2026-00300", docstatus: 0, status: "Draft", customer_name: "Draft Co" },
];

beforeAll(async () => {
  issa = await custom("Issa JC", ["users", "job_control", "allocation.view"]);
  admin = await createUser("admin", null, "Admin JC");
  dispatcher = await createUser("dispatcher", "mombasa", "Dispatcher JC");
  manager = await createUser("manager", null, "Manager JC");
  truck = await addTruck("KJC101A");
  truck2 = await addTruck("KJC102A");
  const d = await today();
  job = await addJob(d, "mombasa");
  const r = await pool.query(
    `insert into public.allocation_trucks (job_id, date, base_id, truck_id) values ($1, $2, 'mombasa', $3), ($1, $2, 'mombasa', $4) returning id`,
    [job, d, truck, truck2],
  );
  [line1, line2] = r.rows.map((x) => x.id);
  await pool.query(`select public.ethos_ingest($1::jsonb)`, [JSON.stringify({ run: { mode: "test" }, orders })]);
});

describe("job_control permission", () => {
  it("is not in the Admin preset", async () => {
    const { rows } = await pool.query(`select permissions from public.profiles where id = $1`, [admin]);
    expect(rows[0].permissions).not.toContain("job_control");
    expect(rows[0].permissions).toContain("users");
  });

  it("only someone with job_control can give it or take it away", async () => {
    const msg = await asFails(admin, `update public.profiles set permissions = array_append(permissions, 'job_control') where id = $1`, [manager]);
    expect(msg).toMatch(/Only someone with Job control/);
    const msg2 = await asFails(admin, `update public.profiles set permissions = array_remove(permissions, 'job_control') where id = $1`, [issa]);
    expect(msg2).toMatch(/Only someone with Job control/);
    await as(issa, async (c) => {
      const r = await c.query(`update public.profiles set permissions = array_append(permissions, 'job_control') where id = $1 returning permissions`, [manager]);
      expect(r.rows[0]?.permissions ?? []).toContain("job_control");
    });
  });

  it("other permission changes by an admin still work", async () => {
    await as(admin, async (c) => {
      const r = await c.query(`update public.profiles set permissions = array_append(permissions, 'history') where id = $1 returning permissions`, [dispatcher]);
      expect(r.rows[0].permissions).toContain("history");
    });
  });
});

describe("Ethos copies", () => {
  it("are readable only with job_control", async () => {
    for (const u of [admin, dispatcher, manager]) {
      await as(u, async (c) => {
        const r = await c.query(`select count(*)::int n from public.ethos_sales_orders`);
        expect(r.rows[0].n).toBe(0);
      });
    }
    await as(issa, async (c) => {
      const r = await c.query(`select count(*)::int n from public.ethos_sales_orders`);
      expect(r.rows[0].n).toBeGreaterThanOrEqual(3);
      const i = await c.query(`select qty::float, delivered_qty::float, uom from public.ethos_so_items where so_name = 'SAL-ORD-2026-00255'`);
      expect(i.rows).toEqual([{ qty: 100, delivered_qty: 40, uom: "Ton" }]);
    });
  });

  it("cannot be written by signed-in users, and ethos_ingest is for the service role only", async () => {
    expect(await asFails(issa, `insert into public.ethos_sales_orders (name, docstatus) values ('X', 1)`)).toMatch(/permission denied/);
    expect(await asFails(issa, `select public.ethos_ingest('{}'::jsonb)`)).toMatch(/permission denied/);
  });

  it("notes get normalised slip numbers and are linked to the truck by plate; re-sync updates, not duplicates", async () => {
    await asService(async (c) => {
      const n = { name: "MAT-DN-2026-99001", docstatus: 1, status: "To Bill", so_name: "SAL-ORD-2026-00255", plate: "kjc 101a",
        posting_date: "2026-12-10", slip_refs: "04451_ 04452-", per_billed: 0 };
      await c.query(`select public.ethos_ingest($1::jsonb)`, [JSON.stringify({ notes: [n], state: { "Delivery Note": "2026-12-10 10:00:00" } })]);
      await c.query(`select public.ethos_ingest($1::jsonb)`, [JSON.stringify({ notes: [{ ...n, per_billed: 100 }] })]);
      const r = await c.query(`select truck_id, slips, per_billed::int from public.ethos_delivery_notes where name = 'MAT-DN-2026-99001'`);
      expect(r.rows).toEqual([{ truck_id: truck, slips: ["4451", "4452"], per_billed: 100 }]);
      const s = await c.query(`select last_modified from public.ethos_sync_state where doctype = 'Delivery Note'`);
      expect(s.rows[0].last_modified).toBe("2026-12-10 10:00:00");
    });
  });

  it("are not in the audit log", async () => {
    const { rows } = await pool.query(
      `select count(*)::int n from pg_trigger t join pg_class c on c.oid = t.tgrelid
        where c.relname like 'ethos_%' and not t.tgisinternal and t.tgname like '%audit%'`,
    );
    expect(rows[0].n).toBe(0);
  });
});

describe("Job File on allocated trucks", () => {
  it("dispatchers search open Job Files by number, consignee or BL; nothing else is returned", async () => {
    await as(dispatcher, async (c) => {
      const byNo = await c.query(`select * from public.job_file_search('00255')`);
      expect(byNo.rows.map((r) => r.name)).toEqual(["SAL-ORD-2026-00255"]);
      expect(Object.keys(byNo.rows[0]).sort()).toEqual(["bl_number", "consignee", "created", "customer_name", "job_location", "name"]);
      expect((await c.query(`select name from public.job_file_search('bamburi')`)).rows).toHaveLength(1);
      expect((await c.query(`select name from public.job_file_search('medu1234')`)).rows).toHaveLength(1);
      expect((await c.query(`select name from public.job_file_search('old co')`)).rows).toHaveLength(0); // completed
      expect((await c.query(`select name from public.job_file_search('draft')`)).rows).toHaveLength(0); // not submitted
    });
    expect(await asFails(manager, `select * from public.job_file_search('a')`)).toMatch(/can't choose Job Files/);
  });

  it("set_job_file sets one truck or the whole job, and logs each change", async () => {
    await as(dispatcher, async (c) => {
      const one = await c.query(`select public.set_job_file($1, 'sal-ord-2026-00255') r`, [line1]);
      expect(one.rows[0].r).toMatchObject({ ok: true, changed: 1 });
      const all = await c.query(`select public.set_job_file($1, 'SAL-ORD-2026-00255', true) r`, [line1]);
      expect(all.rows[0].r).toMatchObject({ ok: true, changed: 1 });
      const f = await c.query(`select id, job_file from public.allocation_trucks where job_id = $1 order by id`, [job]);
      expect(f.rows.every((r) => r.job_file === "SAL-ORD-2026-00255")).toBe(true);
      const log = await c.query(`select detail from public.allocation_changes where job_id = $1 and kind = 'job_file_changed' order by created_at`, [job]);
      expect(log.rows.map((r) => r.detail)).toEqual(["KJC101A: Job File none → SAL-ORD-2026-00255", "KJC102A: Job File none → SAL-ORD-2026-00255"]);
      const clear = await c.query(`select public.set_job_file($1, null) r`, [line2]);
      expect(clear.rows[0].r).toMatchObject({ ok: true, changed: 1 });
    });
  });

  it("refuses a file that is not in Ethos, and users who can't edit allocations", async () => {
    await as(dispatcher, async (c) => {
      const r = await c.query(`select public.set_job_file($1, 'SAL-ORD-2026-09999') r`, [line1]);
      expect(r.rows[0].r).toMatchObject({ ok: false, error: expect.stringMatching(/not found in Ethos/) });
      const d = await c.query(`select public.set_job_file($1, 'SAL-ORD-2026-00300') r`, [line1]);
      expect(d.rows[0].r.ok).toBe(false); // draft
    });
    await as(manager, async (c) => {
      const r = await c.query(`select public.set_job_file($1, 'SAL-ORD-2026-00255') r`, [line1]);
      expect(r.rows[0].r).toMatchObject({ ok: false });
    });
    expect(await asFails(null, `select public.set_job_file($1, 'SAL-ORD-2026-00255')`, [line1])).toMatch(/permission denied/);
  });

  it("the format of a Job File is checked", async () => {
    await expect(pool.query(`update public.allocation_trucks set job_file = 'hello' where id = $1`, [line1])).rejects.toThrow(/job_file_check/);
  });
});

describe("GPS stops and trips", () => {
  it("are stored by gps_ingest without duplicates, and gps_km_reached finds when 50 km was passed", async () => {
    await pool.query(`update public.trucks set wialon_unit_id = '93100001' where id = $1`, [truck]);
    await asService(async (c) => {
      const p = {
        stops: [{ unit: "93100001", started_at: "2026-12-10T08:00:00+03:00", ended_at: "2026-12-10T08:40:00+03:00", minutes: 40, geofence_ids: [99], place: "Mariakani" }],
        trips: [
          { unit: "93100001", started_at: "2026-12-10T07:00:00+03:00", ended_at: "2026-12-10T07:30:00+03:00", km: 30 },
          { unit: "93100001", started_at: "2026-12-10T07:40:00+03:00", ended_at: "2026-12-10T08:00:00+03:00", km: 25 },
        ],
      };
      await c.query(`select public.gps_ingest($1::jsonb)`, [JSON.stringify(p)]);
      await c.query(`select public.gps_ingest($1::jsonb)`, [JSON.stringify(p)]);
      const s = await c.query(`select count(*)::int n, max(geofence_ids::text) g from public.gps_stops where truck_id = $1`, [truck]);
      expect(s.rows[0]).toEqual({ n: 1, g: "{99}" });
      const k = await c.query(`select reached_at from public.gps_km_reached($1::jsonb, 50)`, [
        JSON.stringify([{ truck_id: truck, after: "2026-12-10T06:55:00+03:00" }, { truck_id: truck, after: "2026-12-10T07:35:00+03:00" }]),
      ]);
      expect(k.rows.map((r) => r.reached_at?.toISOString() ?? null)).toEqual(["2026-12-10T05:00:00.000Z", null]);
    });
  });
});
