import { beforeAll, describe, expect, it } from "vitest";
import { addTruck, as, asFails, createUser, pool } from "./helpers";

// Ethos Sales Invoices (no amounts), Customers and Drivers, copied by ethos-sync.
let admin: string, dispatcher: string, manager: string, jc: string, master: string;

async function userWith(perms: string[], name: string) {
  const { rows } = await pool.query(`insert into auth.users (email) values ($1) returning id`, [`${name}.${Math.random().toString(36).slice(2, 8)}@test.local`]);
  await pool.query(`insert into public.profiles (id, full_name, role, permissions, all_bases) values ($1, $2, null, $3, true)`, [rows[0].id, name, perms]);
  return rows[0].id as string;
}

async function ingest(p: unknown) {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("set local role service_role");
    const r = (await c.query(`select public.ethos_ingest_extra($1::jsonb) r`, [JSON.stringify(p)])).rows[0].r;
    await c.query("commit");
    return r;
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}

const INV = {
  name: "ACC-SINV-2026-79001", docstatus: 1, status: "Unpaid", customer: "Autoports Msa KES AC", customer_name: "INVOICE TEST PAYER",
  consignee: "INVOICE TEST CONSIGNEE", posting_date: "2026-12-18", due_date: "2027-01-17", is_return: false, is_debit_note: false,
  return_against: null, amended_from: null, bl_number: "BL1", so_name: "SAL-ORD-2026-79164", created_at: "2026-12-18T10:00:00+03:00",
  modified_at: "2026-12-18T11:00:00+03:00",
};

beforeAll(async () => {
  admin = await createUser("admin", null, "Admin I");
  dispatcher = await createUser("dispatcher", "mombasa", "Dispatcher I");
  manager = await createUser("manager", null, "Manager I");
  jc = await userWith(["job_control"], "JC I");
  master = await userWith(["master_data"], "Master I");
  await addTruck("KIV901A");
  const r = await ingest({
    invoices: [{ ...INV, items: [
      { idx: 1, so_name: "SAL-ORD-2026-79164", dn_name: "MAT-DN-2026-79101", plate: "KIV901A", slip_ref: "61001" },
      { idx: 2, so_name: "SAL-ORD-2026-79164", dn_name: "MAT-DN-2026-79102", plate: "KIV902A", slip_ref: null },
    ] }],
    customers: [{ name: "CUST-TEST-1", customer_name: "CUSTOMER TEST SPELLING", customer_group: "Commercial", customer_type: "Company", territory: "Kenya", disabled: false }],
    drivers: [
      { name: "HR-DRI-2026-79501", full_name: "ETHOS ONLY DRIVER", status: "Active", phone: "0712000000" },
    ],
    state: { "Sales Invoice": "2026-12-18 11:00:00" },
  });
  expect(r).toEqual({ ok: true, invoices: 1, invoice_items: 2, customers: 1, drivers: 1 });
});

describe("who sees invoices", () => {
  it("only job_control reads invoices and their lines", async () => {
    for (const u of [dispatcher, manager, admin, master]) {
      const n = await as(u, async (c) => [
        (await c.query(`select count(*)::int n from public.ethos_sales_invoices`)).rows[0].n,
        (await c.query(`select count(*)::int n from public.ethos_invoice_items`)).rows[0].n,
      ]);
      expect(n).toEqual([0, 0]);
    }
    const n = await as(jc, async (c) => [
      (await c.query(`select count(*)::int n from public.ethos_sales_invoices where name = $1`, [INV.name])).rows[0].n,
      (await c.query(`select count(*)::int n from public.ethos_invoice_items where invoice_name = $1`, [INV.name])).rows[0].n,
    ]);
    expect(n).toEqual([1, 2]);
  });

  it("nobody signed in can write them", async () => {
    expect(await asFails(jc, `insert into public.ethos_sales_invoices (name, docstatus) values ('X', 1)`)).toMatch(/permission denied/);
    expect(await asFails(jc, `delete from public.ethos_invoice_items`)).toMatch(/permission denied/);
    expect((await pool.query(`select count(*)::int n from public.ethos_invoice_items where invoice_name = $1`, [INV.name])).rows[0].n).toBe(2);
  });

  it("there is no money column", async () => {
    const { rows } = await pool.query(`select column_name from information_schema.columns where table_schema = 'public'
      and table_name in ('ethos_sales_invoices', 'ethos_invoice_items') and column_name ~* '(rate|amount|total|tax|price|outstanding|paid)'`);
    expect(rows).toEqual([]);
  });
});

describe("customers and drivers", () => {
  it("Master data or job_control read them; dispatchers and managers do not", async () => {
    for (const [u, want] of [[master, 1], [jc, 1], [dispatcher, 0], [manager, 0]] as const) {
      const n = await as(u, async (c) => (await c.query(`select count(*)::int n from public.ethos_customers where name = 'CUST-TEST-1'`)).rows[0].n
        + (await c.query(`select count(*)::int n from public.ethos_drivers where name = 'HR-DRI-2026-79501'`)).rows[0].n);
      expect(n).toBe(want * 2);
    }
  });

  it("customer and invoice payer spellings wait for mapping", async () => {
    const { rows } = await pool.query(`select ethos_name, kind from public.client_ethos_names where ethos_name in ('CUSTOMER TEST SPELLING', 'INVOICE TEST PAYER', 'INVOICE TEST CONSIGNEE') order by 1`);
    expect(rows).toEqual([
      { ethos_name: "CUSTOMER TEST SPELLING", kind: "pending" },
      { ethos_name: "INVOICE TEST CONSIGNEE", kind: "pending" },
      { ethos_name: "INVOICE TEST PAYER", kind: "pending" },
    ]);
  });

  it("the driver list shows Ethos-only drivers with phone and status", async () => {
    const r = await as(master, async (c) => (await c.query(`select * from public.ethos_driver_list() where ethos_id = 'HR-DRI-2026-79501'`)).rows[0]);
    expect(r).toMatchObject({ ethos_name: "ETHOS ONLY DRIVER", notes: 0, trips: 0, ethos_phone: "0712000000", ethos_status: "Active", driver_id: null });
    expect(await asFails(jc, `select * from public.ethos_driver_list()`)).toMatch(/Master data/);
  });
});

describe("ingest", () => {
  it("only the service role can run it", async () => {
    for (const u of [admin, jc, master]) {
      expect(await asFails(u, `select public.ethos_ingest_extra('{}'::jsonb)`)).toMatch(/permission denied/);
    }
  });

  it("an invoice sent without lines keeps its lines; with lines replaces them", async () => {
    await ingest({ invoices: [{ ...INV, status: "Paid" }] });
    let { rows } = await pool.query(`select i.status, (select count(*)::int from public.ethos_invoice_items t where t.invoice_name = i.name) n from public.ethos_sales_invoices i where name = $1`, [INV.name]);
    expect(rows[0]).toEqual({ status: "Paid", n: 2 });
    await ingest({ invoices: [{ ...INV, items: [{ idx: 1, so_name: INV.so_name, dn_name: "MAT-DN-2026-79101", plate: "KIV901A", slip_ref: "61001" }] }] });
    ({ rows } = await pool.query(`select count(*)::int n from public.ethos_invoice_items where invoice_name = $1`, [INV.name]));
    expect(rows[0].n).toBe(1);
  });

  it("records the sync position", async () => {
    const { rows } = await pool.query(`select * from public.ethos_sync_state where doctype = 'Sales Invoice'`);
    expect(JSON.stringify(rows[0])).toContain("2026-12-18 11:00:00");
  });

  it("links invoice lines to trucks, also when the truck is added later", async () => {
    let { rows } = await pool.query(`select truck_id is not null linked from public.ethos_invoice_items where invoice_name = $1 and idx = 1`, [INV.name]);
    expect(rows[0].linked).toBe(true);
    await ingest({ invoices: [{ ...INV, items: [{ idx: 1, so_name: INV.so_name, dn_name: null, plate: "KIV903A", slip_ref: null }] }] });
    ({ rows } = await pool.query(`select truck_id from public.ethos_invoice_items where invoice_name = $1`, [INV.name]));
    expect(rows[0].truck_id).toBeNull();
    const truck = await addTruck("KIV903A");
    ({ rows } = await pool.query(`select truck_id from public.ethos_invoice_items where invoice_name = $1`, [INV.name]));
    expect(rows[0].truck_id).toBe(truck);
  });
});

describe("audit", () => {
  it("the Ethos copies are not in the audit log", async () => {
    const { rows } = await pool.query(`select c.relname from pg_trigger t join pg_class c on c.oid = t.tgrelid
      where not t.tgisinternal and t.tgname ilike '%audit%' and c.relname in ('ethos_sales_invoices', 'ethos_invoice_items', 'ethos_customers', 'ethos_drivers')`);
    expect(rows).toEqual([]);
    expect((await pool.query(`select count(*)::int n from public.audit_log where table_name in ('ethos_sales_invoices', 'ethos_invoice_items', 'ethos_customers', 'ethos_drivers')`)).rows[0].n).toBe(0);
  });
});
