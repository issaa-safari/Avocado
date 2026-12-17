import type { PoolClient } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { addTruck, as, asFails, createUser, pool } from "./helpers";

// GPS from Wialon: written only by the gps-sync Edge Function (service role) through gps_ingest.
let admin: string;
let clerk: string;
const T: Record<string, string> = {};

/** Run as the service role (what the Edge Function uses); always rolled back. */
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

const ingest = (c: PoolClient, p: unknown) =>
  c.query<{ r: Record<string, unknown> }>(`select public.gps_ingest($1::jsonb) as r`, [JSON.stringify(p)]).then((x) => x.rows[0].r);

beforeAll(async () => {
  admin = await createUser("admin", null, "GPS Ingest Admin");
  clerk = await createUser("clerk", "mombasa", "GPS Clerk");
  for (const [p, u] of [
    ["KGQ201A", "91000001"],
    ["KGQ202A", "91000002"],
  ]) {
    T[p] = await addTruck(p, "mombasa");
    await pool.query(`update public.trucks set wialon_unit_id = $2 where id = $1`, [T[p], u]);
  }
});

describe("GPS ingest", () => {
  it("site type comes from the geofence name", async () => {
    const { rows } = await pool.query(
      `select n, app.geofence_site_type(n) t from unnest($1::text[]) n`,
      [["CUST - APEX Coil", "Cust EPZA", "ROOFINGS ROLLING MILLS, UG", "ICD - Embakasi (loading)", "BORDER - Busia", "NFT YARD",
        "PORT - TERMINAL", "STOP - Salgaa", "New geofence"]],
    );
    expect(rows.map((r) => r.t)).toEqual(["customer", "customer", "customer", "loading", "border", "yard", "yard", "other", "other"]);
  });

  it("signed-in users can't write GPS data or call ingest", async () => {
    expect(await asFails(clerk, `select public.gps_ingest('{}'::jsonb)`)).toMatch(/permission denied/);
    expect(
      await asFails(clerk, `insert into public.gps_daily (truck_id, date) values ($1, '2026-12-01')`, [T.KGQ201A]),
    ).toMatch(/permission denied|row-level security/);
  });

  it("daily figures upsert per truck and date; unknown units are ignored", async () => {
    await asService(async (c) => {
      const day = { unit: "91000001", date: "2026-12-13", km: 21.354, driving_hours: 3.53, engine_hours: 5, idle_hours: 1.47,
        max_speed: 39, first_move: "2026-12-13T02:19:51+03:00", last_move: "2026-12-13T22:37:40+03:00", night_km: 4.2 };
      const r = await ingest(c, { run: { mode: "test" }, daily: [day, { ...day, unit: "99999999" }] });
      expect(r.daily).toBe(1);
      await ingest(c, { daily: [{ ...day, km: 30 }] });
      const { rows } = await c.query(`select km, night_km, max_speed from public.gps_daily where truck_id = $1`, [T.KGQ201A]);
      expect(rows).toEqual([{ km: "30.0", night_km: "4.2", max_speed: 39 }]);
      await c.query("reset role"); // read the audit log as the owner
      const log = await c.query(`select count(*)::int n from public.audit_log where table_name = 'gps_daily' and row_id in
                                  (select id::text from public.gps_daily where truck_id = $1)`, [T.KGQ201A]);
      expect(log.rows[0].n).toBe(0); // GPS sync tables are not audited (since 16/12)
    });
  });

  it("visits split at midnight or by a short gap merge into one; short and 'other' ones are dropped", async () => {
    await asService(async (c) => {
      const v = (a: string, b: string, name = "CUST - APEX Coil", ongoing = false) =>
        ({ unit: "91000002", geofence_id: 7, geofence_name: name, arrived_at: a, left_at: b, ongoing });
      await ingest(c, { geofences: [{ id: 7, name: "CUST - APEX Coil" }], visits: [
        v("2026-12-12T20:00:00+03:00", "2026-12-12T23:59:59+03:00"),
        { ...v("2026-12-12T10:00:00+03:00", "2026-12-12T12:00:00+03:00", "STOP - Salgaa"), geofence_id: 40 },
      ] });
      await ingest(c, { visits: [v("2026-12-13T00:00:00+03:00", "2026-12-13T03:30:00+03:00"),
        v("2026-12-13T03:35:00+03:00", "2026-12-13T05:00:00+03:00", "CUST - APEX Coil", true)] });
      const { rows } = await c.query(
        `select site_type, hours, ongoing, to_char(arrived_at at time zone 'Africa/Nairobi', 'DD HH24:MI') a
           from public.site_visits where truck_id = $1`, [T.KGQ202A]);
      expect(rows).toEqual([{ site_type: "customer", hours: "9.00", ongoing: true, a: "12 20:00" }]);
      const g = await c.query(`select site_type from public.gps_geofences where wialon_id = 7`);
      expect(g.rows[0].site_type).toBe("customer");
    });
  });

  it("waiting time: hours over the client's free hours", async () => {
    const client = (await pool.query(`insert into public.clients (name, free_hours) values ('GPS Waiting Client', 3) returning id`)).rows[0].id;
    try {
      await asService(async (c) => {
        await c.query(`insert into public.client_geofences (client_id, wialon_geofence_id) values ($1, 7)`, [client]);
        await c.query(`insert into public.gps_geofences (wialon_id, name, site_type) values (7, 'CUST - APEX Coil', 'customer')
                       on conflict do nothing`);
        await ingest(c, { visits: [{ unit: "91000002", geofence_id: 7, geofence_name: "CUST - APEX Coil",
          arrived_at: "2026-12-10T08:00:00+03:00", left_at: "2026-12-10T15:30:00+03:00" }] });
        await c.query("reset role"); // the view reads trucks (the test shim's service role has no table grants)
        const { rows } = await c.query(`select plate, client_name, hours, hours_over, arrived_date::text d
                                          from public.client_site_visits where truck_id = $1`, [T.KGQ202A]);
        expect(rows).toEqual([{ plate: "KGQ202A", client_name: "GPS Waiting Client", hours: "7.50", hours_over: "4.50", d: "2026-12-10" }]);
      });
    } finally {
      await pool.query(`delete from public.clients where id = $1`, [client]);
    }
  });

  it("only Master data links geofences to clients", async () => {
    const client = (await pool.query(`select id from public.clients limit 1`)).rows[0].id;
    expect(await asFails(clerk, `insert into public.client_geofences (client_id, wialon_geofence_id) values ($1, 8)`, [client]))
      .toMatch(/row-level security/);
    await as(admin, async (c) => {
      await c.query(`insert into public.client_geofences (client_id, wialon_geofence_id) values ($1, 8)`, [client]);
    });
  });

  it("long stops merge when they touch; speeding is one row per start; positions never go back", async () => {
    await asService(async (c) => {
      const stop = (a: string, b: string) => ({ unit: "91000001", kind: "long_stop", started_at: a, ended_at: b, place: "Salgaa" });
      const speed = { unit: "91000001", kind: "speeding", started_at: "2026-12-13T11:37:15+03:00",
        ended_at: "2026-12-13T11:39:55+03:00", max_speed: 99, place: "Naivasha Rd", lat: -0.92, lon: 36.52 };
      await ingest(c, { events: [stop("2026-12-12T21:00:00+03:00", "2026-12-12T23:59:59+03:00"), speed] });
      await ingest(c, { events: [stop("2026-12-13T00:00:00+03:00", "2026-12-13T02:00:00+03:00"), speed] });
      const { rows } = await c.query(`select kind, minutes, max_speed from public.gps_events where truck_id = $1 order by kind`, [T.KGQ201A]);
      expect(rows).toEqual([{ kind: "long_stop", minutes: 300, max_speed: null }, { kind: "speeding", minutes: 3, max_speed: 99 }]);

      const pos = (at: string, lat: number) => ({ unit: "91000001", at, lat, lon: 39.6, speed: 12, place: "Moi Avenue" });
      await ingest(c, { positions: [pos("2026-12-14T10:00:00+03:00", -4.05)] });
      await ingest(c, { positions: [pos("2026-12-14T09:00:00+03:00", -1)] });
      const p = await c.query(`select lat, place from public.gps_last_position where truck_id = $1`, [T.KGQ201A]);
      expect(p.rows).toEqual([{ lat: -4.05, place: "Moi Avenue" }]);
    });
  });

  it("everyone signed in can read GPS data", async () => {
    await as(clerk, async (c) => {
      await c.query(`select * from public.gps_daily limit 1`);
      await c.query(`select * from public.client_site_visits limit 1`);
      await c.query(`select * from public.gps_sync_log limit 1`);
    });
  });
});
