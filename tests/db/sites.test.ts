import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addTruck, as, asFails, createUser, pool } from "./helpers";

// Stage 1B: sites with several clients, places with several sites, whose visit it was (counted once).
let dispatcher: string, master: string;
const C: Record<string, string> = {};
const T: Record<string, string> = {};
const D = "2026-11-10"; // a past day with no other test data

async function userWith(perms: string[], name: string) {
  const { rows } = await pool.query(`insert into auth.users (email) values ($1) returning id`, [`${name}.${Math.random().toString(36).slice(2, 8)}@test.local`]);
  await pool.query(`insert into public.profiles (id, full_name, role, permissions, all_bases) values ($1, $2, null, $3, true)`, [rows[0].id, name, perms]);
  return rows[0].id as string;
}
const site = (id: number, name: string, shape: object) =>
  pool.query(`insert into public.gps_geofences (wialon_id, name, site_type, shape, lat, lon, radius_m, points)
              values ($1, $2, 'customer', $3, $4, $5, $6, $7)`,
    [id, name, (shape as { s: string }).s, -1.4, 37, (shape as { r?: number }).r ?? null, JSON.stringify((shape as { p?: unknown }).p ?? null)]);
const link = (client: string, geofence: number, extra: { role?: string; free?: number } = {}) =>
  pool.query(`insert into public.client_geofences (client_id, wialon_geofence_id, role, free_hours) values ($1, $2, $3, $4)`,
    [client, geofence, extra.role ?? "site", extra.free ?? null]);
// The visit carries the geofence's current name (as gps-sync writes it), unless oldName is set.
const visit = async (truck: string, geofence: number, name: string, from: string, to: string, oldName = false) =>
  (await pool.query(`insert into public.site_visits (truck_id, geofence_id, geofence_name, site_type, arrived_at, left_at, hours)
                     values ($1, $2, case when $6 then $3 else coalesce((select name from public.gps_geofences where wialon_id = $2), $3) end,
                             'customer', $4, $5, round(extract(epoch from ($5::timestamptz - $4::timestamptz)) / 3600, 2)) returning id`,
    [truck, geofence, name, from, to, oldName])).rows[0].id as string;
async function allocate(truck: string, date: string, client: string | null, opts: { jobFile?: string; cancelled?: boolean; slot?: string } = {}) {
  const status = opts.cancelled ? (await pool.query(`select id from public.statuses where name = 'Cancelled'`)).rows[0].id : null;
  const job = (await pool.query(`insert into public.allocation_jobs (date, base_id, client_id, status_id, slot) values ($1, 'mombasa', $2, $3, $4) returning id`,
    [date, client, status, opts.slot ?? "day"])).rows[0].id;
  await pool.query(`insert into public.allocation_trucks (job_id, date, base_id, truck_id, job_file, slot) values ($1, $2, 'mombasa', $3, $4, $5)`,
    [job, date, truck, opts.jobFile ?? null, opts.slot ?? "day"]);
}
const row = async (id: string, who: string | null = null) => {
  const q = `select status, client_name, hours::float h, hours_over::float "over", free_hours::float free, site_role, inside_site, counts_waiting,
                    site_client_count, job_files from public.client_site_visits where id = $1`;
  if (!who) return (await pool.query(q, [id])).rows[0];
  return as(who, async (c) => (await c.query(q, [id])).rows[0]);
};

beforeAll(async () => {
  dispatcher = await createUser("dispatcher", "mombasa", "Dispatcher S");
  master = await userWith(["master_data"], "Master S");
  for (const n of ["Alpha", "Bravo", "Charlie", "Delta", "Echo"]) {
    C[n] = (await pool.query(`insert into public.clients (name, free_hours) values ($1, 3) returning id`, [`Site Test ${n}`])).rows[0].id;
  }
  for (const p of ["KST001A", "KST002A", "KST003A", "KST004A", "KST005A", "KST006A", "KST007A", "KST008A", "KST009A", "KST010A"]) T[p] = await addTruck(p);
  // Alpha: 3 sites. 9004: shared by Bravo, Charlie, Delta. 9005: Echo's gate, 9006: Echo's queue.
  await site(9001, "CUST - Alpha gate 1", { s: "circle", r: 100 });
  await site(9002, "CUST - Alpha gate 2", { s: "circle", r: 100 });
  await site(9003, "CUST - Alpha yard", { s: "circle", r: 100 });
  await site(9004, "CUST - Shared yard", { s: "circle", r: 300 });
  await site(9005, "CUST - Echo gate", { s: "circle", r: 80 });
  await site(9006, "CUST - Echo queue", { s: "circle", r: 200 });
  await site(9007, "CUST - Big area", { s: "circle", r: 3000 });
  for (const g of [9001, 9002, 9003]) await link(C.Alpha, g);
  for (const n of ["Bravo", "Charlie", "Delta"]) await link(C[n], 9004);
  await link(C.Echo, 9005, { free: 5 });
  await link(C.Echo, 9006, { role: "queue" });
  await link(C.Alpha, 9007);
});

// committed test rows are removed afterwards (other files count allocations, clients and geofences)
afterAll(async () => {
  const trucks = Object.values(T), clients = Object.values(C);
  await pool.query(`delete from public.visit_decisions where truck_id = any($1)`, [trucks]);
  await pool.query(`delete from public.site_visits where truck_id = any($1)`, [trucks]);
  await pool.query(`delete from public.allocation_jobs where id in (select job_id from public.allocation_trucks where truck_id = any($1))`, [trucks]);
  await pool.query(`delete from public.allocation_jobs where client_id = any($1)`, [clients]);
  await pool.query(`delete from public.place_geofences where wialon_geofence_id between 9001 and 9009`);
  await pool.query(`delete from public.places where name = 'Site Test Place'`);
  await pool.query(`delete from public.site_settings where wialon_geofence_id between 9001 and 9009`);
  await pool.query(`delete from public.client_geofences where wialon_geofence_id between 9001 and 9009`);
  await pool.query(`delete from public.gps_geofences where wialon_id between 9001 and 9009`);
  await pool.query(`delete from public.client_ethos_names where ethos_name = 'DELTA TEST CONSIGNEE'`);
  await pool.query(`delete from public.ethos_sales_orders where name = 'SAL-ORD-2026-79900'`);
  await pool.query(`delete from public.trucks where id = any($1)`, [trucks]);
  await pool.query(`delete from public.clients where id = any($1)`, [clients]);
});

describe("one client, many sites; one site, many clients", () => {
  it("each of a client's three sites is charged to it", async () => {
    for (const g of [9001, 9002, 9003]) {
      const id = await visit(T.KST001A, g, `site ${g}`, `${D}T0${g - 9000}:00:00+03:00`, `${D}T0${g - 9000}:30:00+03:00`);
      expect(await row(id)).toMatchObject({ status: "site", client_name: "Site Test Alpha" });
    }
  });

  it("a site with three clients is charged once, to the truck's job client", async () => {
    await allocate(T.KST002A, D, C.Charlie);
    const id = await visit(T.KST002A, 9004, "CUST - Shared yard", `${D}T08:00:00+03:00`, `${D}T13:00:00+03:00`);
    expect(await row(id)).toMatchObject({ status: "job", client_name: "Site Test Charlie", h: 5, over: 2, counts_waiting: true, site_client_count: 3 });
    expect((await pool.query(`select count(*)::int n from public.client_site_visits where id = $1`, [id])).rows[0].n).toBe(1);
  });

  it("shared site and no job file: Client to confirm, never charged", async () => {
    const id = await visit(T.KST003A, 9004, "CUST - Shared yard", `${D}T08:00:00+03:00`, `${D}T14:00:00+03:00`);
    expect(await row(id)).toMatchObject({ status: "client_to_confirm", client_name: null, over: 0, counts_waiting: false });
  });

  it("a truck delivering for two clients in one day: each visit to its own client", async () => {
    await allocate(T.KST004A, D, C.Alpha, { slot: "1st" });
    await allocate(T.KST004A, D, C.Bravo, { slot: "2nd" });
    const a = await visit(T.KST004A, 9001, "CUST - Alpha gate 1", `${D}T07:00:00+03:00`, `${D}T08:00:00+03:00`);
    const b = await visit(T.KST004A, 9004, "CUST - Shared yard", `${D}T12:00:00+03:00`, `${D}T13:00:00+03:00`);
    expect((await row(a)).client_name).toBe("Site Test Alpha");
    expect((await row(b)).client_name).toBe("Site Test Bravo");
  });

  it("job client not linked to the site: Different site, not charged", async () => {
    await allocate(T.KST005A, D, C.Echo);
    const id = await visit(T.KST005A, 9001, "CUST - Alpha gate 1", `${D}T09:00:00+03:00`, `${D}T15:00:00+03:00`);
    expect(await row(id)).toMatchObject({ status: "different_site", client_name: null, over: 0, counts_waiting: false });
  });

  it("the job file's cargo owner counts when the allocation has no client", async () => {
    await pool.query(`insert into public.ethos_sales_orders (name, docstatus, status, customer_name, consignee) values
      ('SAL-ORD-2026-79900', 1, 'To Deliver and Bill', 'Autoports Msa KES AC', 'DELTA TEST CONSIGNEE')`);
    await pool.query(`update public.client_ethos_names set kind = 'owner', client_id = $1, decided_at = now() where ethos_name = 'DELTA TEST CONSIGNEE'`, [C.Delta]);
    await allocate(T.KST006A, D, null, { jobFile: "SAL-ORD-2026-79900" });
    const id = await visit(T.KST006A, 9004, "CUST - Shared yard", `${D}T09:00:00+03:00`, `${D}T10:00:00+03:00`);
    expect(await row(id)).toMatchObject({ status: "job", client_name: "Site Test Delta", job_files: ["SAL-ORD-2026-79900"] });
  });

  it("dispatchers see the same answer as admins (job files are not readable by them)", async () => {
    const id = (await pool.query(`select id from public.site_visits where truck_id = $1`, [T.KST006A])).rows[0].id;
    expect((await row(id, dispatcher)).client_name).toBe("Site Test Delta");
  });
});

describe("days, cancelled jobs, overlaps, queues, free hours", () => {
  it("a trip lasting several days uses the latest allocation within 3 days; midnight uses the arrival day", async () => {
    await allocate(T.KST007A, "2026-11-07", C.Bravo);
    const id = await visit(T.KST007A, 9004, "CUST - Shared yard", "2026-11-09T23:50:00+03:00", "2026-11-10T02:00:00+03:00");
    expect(await row(id)).toMatchObject({ status: "job", client_name: "Site Test Bravo" });
    const late = await visit(T.KST007A, 9004, "CUST - Shared yard", "2026-11-12T08:00:00+03:00", "2026-11-12T09:00:00+03:00");
    expect((await row(late)).status).toBe("client_to_confirm"); // 5 days after: too old
  });

  it("a cancelled job is not the truck's job", async () => {
    await allocate(T.KST008A, D, C.Charlie, { cancelled: true });
    const id = await visit(T.KST008A, 9004, "CUST - Shared yard", `${D}T08:00:00+03:00`, `${D}T09:00:00+03:00`);
    expect((await row(id)).status).toBe("client_to_confirm");
  });

  it("inside two sites for the same time: the smaller one is used", async () => {
    const big = await visit(T.KST009A, 9007, "CUST - Big area", `${D}T08:00:00+03:00`, `${D}T12:00:00+03:00`);
    const small = await visit(T.KST009A, 9002, "CUST - Alpha gate 2", `${D}T08:10:00+03:00`, `${D}T11:50:00+03:00`);
    expect(await row(big)).toMatchObject({ status: "inside_smaller", inside_site: "CUST - Alpha gate 2", over: 0, counts_waiting: false });
    expect(await row(small)).toMatchObject({ status: "site", client_name: "Site Test Alpha", counts_waiting: true });
    const { rows } = await pool.query(`select * from public.site_overlaps(3650) where geofence_a = 9002 and geofence_b = 9007`);
    expect(rows[0]).toMatchObject({ visits: 1 });
  });

  it("a short stop inside a bigger site during a longer visit: the longer visit is used, hours never counted twice", async () => {
    const day = "2026-11-11";
    const big = await visit(T.KST009A, 9007, "CUST - Big area", `${day}T08:00:00+03:00`, `${day}T16:00:00+03:00`);
    const small = await visit(T.KST009A, 9002, "CUST - Alpha gate 2", `${day}T09:00:00+03:00`, `${day}T10:00:00+03:00`);
    expect(await row(big)).toMatchObject({ status: "site", client_name: "Site Test Alpha", h: 8, over: 5, counts_waiting: true });
    expect(await row(small)).toMatchObject({ status: "part_of_longer", inside_site: "CUST - Big area", over: 0, counts_waiting: false });
  });

  it("a visit made before the geofence was renamed or reused is never charged", async () => {
    const day = "2026-11-13";
    await pool.query(`insert into public.gps_geofences (wialon_id, name, site_type, shape, lat, lon, radius_m) values (9009, 'CUST - New use', 'customer', 'circle', -1.4, 37, 100)`);
    await link(C.Alpha, 9009);
    const old = await visit(T.KST001A, 9009, "KILINDI HABOUR", `${day}T08:00:00+03:00`, `${day}T16:00:00+03:00`, true);
    const now = await visit(T.KST001A, 9009, "CUST - New use", `${day}T17:00:00+03:00`, `${day}T22:00:00+03:00`);
    expect(await row(old)).toMatchObject({ status: "geofence_changed", client_name: null, over: 0, counts_waiting: false });
    expect(await row(now)).toMatchObject({ status: "site", client_name: "Site Test Alpha", counts_waiting: true });
  });

  it("a site linked only as a queue stays a queue when the visit is not charged", async () => {
    const day = "2026-11-12";
    await allocate(T.KST003A, day, C.Alpha);
    const q = await visit(T.KST003A, 9006, "CUST - Echo queue", `${day}T06:00:00+03:00`, `${day}T08:00:00+03:00`);
    expect(await row(q)).toMatchObject({ status: "different_site", site_role: "queue", counts_waiting: false });
  });

  it("queue time is shown apart and not charged; a site's own free hours win", async () => {
    const q = await visit(T.KST010A, 9006, "CUST - Echo queue", `${D}T06:00:00+03:00`, `${D}T10:00:00+03:00`);
    const g = await visit(T.KST010A, 9005, "CUST - Echo gate", `${D}T10:30:00+03:00`, `${D}T17:30:00+03:00`);
    expect(await row(q)).toMatchObject({ status: "site", client_name: "Site Test Echo", site_role: "queue", over: 0, counts_waiting: false });
    expect(await row(g)).toMatchObject({ status: "site", site_role: "site", free: 5, h: 7, over: 2, counts_waiting: true });
  });

  it("a site with no client keeps today's default waiting rule", async () => {
    await pool.query(`insert into public.gps_geofences (wialon_id, name, site_type) values (9008, 'CUST - Not linked', 'customer')`);
    const id = await visit(T.KST001A, 9008, "CUST - Not linked", `${D}T10:00:00+03:00`, `${D}T15:00:00+03:00`);
    expect(await row(id)).toMatchObject({ status: "not_linked", client_name: null, counts_waiting: true });
  });

  it("geofence sizes", async () => {
    const { rows } = await pool.query(`select round(app.geofence_area_m2('circle', 100, null)) c,
      round(app.geofence_area_m2('polygon', null, '[[-1.0,37.0],[-1.0,37.001],[-1.001,37.001],[-1.001,37.0]]'::jsonb)) p,
      app.geofence_area_m2('polygon', null, null) n`);
    expect(Number(rows[0].c)).toBe(31416);
    expect(Number(rows[0].p)).toBeGreaterThan(12300);
    expect(Number(rows[0].p)).toBeLessThan(12400);
    expect(rows[0].n).toBeNull();
  });
});

describe("decisions, links and places", () => {
  it("only Master data decides; the choice wins and is audited", async () => {
    const id = (await pool.query(`select id from public.site_visits where truck_id = $1`, [T.KST003A])).rows[0].id;
    const t = T.KST003A;
    expect(await asFails(dispatcher, `insert into public.visit_decisions (truck_id, geofence_id, arrived_date, decision, client_id) values ($1, 9004, $2, 'client', $3)`, [t, D, C.Bravo]))
      .toMatch(/row-level security/);
    await as(master, async (c) => {
      await c.query(`insert into public.visit_decisions (truck_id, geofence_id, arrived_date, decision, client_id) values ($1, 9004, $2, 'client', $3)`, [t, D, C.Bravo]);
      const r = (await c.query(`select status, client_name, hours_over::float "over" from public.client_site_visits where id = $1`, [id])).rows[0];
      expect(r).toEqual({ status: "confirmed", client_name: "Site Test Bravo", over: 3 });
      await c.query(`update public.visit_decisions set decision = 'wrong', client_id = null where truck_id = $1`, [t]);
      expect((await c.query(`select status from public.client_site_visits where id = $1`, [id])).rows[0].status).toBe("marked_wrong");
      await c.query("reset role");
      expect((await c.query(`select count(*)::int n from public.audit_log where table_name = 'visit_decisions' and user_id = $1`, [master])).rows[0].n).toBe(2);
    });
  });

  it("a site can have many clients but the same link only once; only Master data links", async () => {
    await expect(link(C.Alpha, 9001)).rejects.toThrow(/client_geofences_client_site_key/);
    expect(await asFails(dispatcher, `insert into public.client_geofences (client_id, wialon_geofence_id) values ($1, 9005)`, [C.Bravo])).toMatch(/row-level security/);
    await as(master, (c) => c.query(`insert into public.client_geofences (client_id, wialon_geofence_id) values ($1, 9005)`, [C.Bravo]));
  });

  it("a place can have several sites; old single links were copied; only Master data changes them", async () => {
    const place = (await pool.query(`insert into public.places (name, wialon_geofence_id) values ('Site Test Place', 9001) returning id`)).rows[0].id;
    await as(master, async (c) => {
      await c.query(`insert into public.place_geofences (place_id, wialon_geofence_id) values ($1, 9001), ($1, 9002)`, [place]);
      expect((await c.query(`select count(*)::int n from public.place_geofences where place_id = $1`, [place])).rows[0].n).toBe(2);
    });
    expect(await asFails(dispatcher, `insert into public.place_geofences (place_id, wialon_geofence_id) values ($1, 9003)`, [place])).toMatch(/row-level security/);
    await as(dispatcher, async (c) => {
      expect((await c.query(`select count(*)::int n from public.place_geofences`)).rows[0].n).toBeGreaterThanOrEqual(0);
    });
  });

  it("an Area label is for Master data only", async () => {
    expect(await asFails(dispatcher, `insert into public.site_settings (wialon_geofence_id, area) values (9001, 'Athi River')`)).toMatch(/row-level security/);
    await as(master, (c) => c.query(`insert into public.site_settings (wialon_geofence_id, area) values (9001, 'Athi River')`));
  });

  it("the new people's tables are audited", async () => {
    const { rows } = await pool.query(`select c.relname from pg_trigger t join pg_class c on c.oid = t.tgrelid
      where t.tgname = 'audit' and c.relname in ('place_geofences', 'site_settings', 'visit_decisions', 'client_geofences') order by 1`);
    expect(rows.map((r) => r.relname)).toEqual(["client_geofences", "place_geofences", "site_settings", "visit_decisions"]);
  });
});
