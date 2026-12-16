import type { PoolClient } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { addTruck, pool } from "./helpers";

// Site types set by hand (16/12): the GPS sync keeps a locked type, visits use the stored type,
// and GPS sync tables are no longer audited.
let truck: string;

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
  c.query(`select public.gps_ingest($1::jsonb) as r`, [JSON.stringify(p)]).then((x) => x.rows[0].r as Record<string, number>);

beforeAll(async () => {
  truck = await addTruck("KGS301A", "mombasa");
  await pool.query(`update public.trucks set wialon_unit_id = '93000001' where id = $1`, [truck]);
});

describe("GPS site types", () => {
  it("a locked type survives the sync; an unlocked one follows the name rule", async () => {
    await asService(async (c) => {
      await ingest(c, { geofences: [{ id: 9001, name: "PORT - TERMINAL" }, { id: 9002, name: "TEST YARD" }] });
      await c.query("reset role");
      await c.query(`update public.gps_geofences set site_type = 'loading', type_locked = true where wialon_id = 9001`);
      await c.query(`update public.gps_geofences set site_type = 'loading' where wialon_id = 9002`);
      await c.query("set local role service_role");
      await ingest(c, { geofences: [{ id: 9001, name: "PORT - TERMINAL" }, { id: 9002, name: "TEST YARD" }] });
      await c.query("reset role");
      const { rows } = await c.query(`select wialon_id, site_type from public.gps_geofences where wialon_id in (9001, 9002) order by 1`);
      expect(rows.map((r) => r.site_type)).toEqual(["loading", "yard"]);
    });
  });

  it("visits take the site's stored type, and the same visit synced twice stays one row", async () => {
    await asService(async (c) => {
      await ingest(c, { geofences: [{ id: 9003, name: "PORT - TERMINAL 2" }] });
      await c.query("reset role");
      await c.query(`update public.gps_geofences set site_type = 'loading', type_locked = true where wialon_id = 9003`);
      await c.query("set local role service_role");
      const visit = { unit: "93000001", geofence_id: 9003, geofence_name: "PORT - TERMINAL 2",
        arrived_at: "2026-12-15T08:00:00+03:00", left_at: "2026-12-15T10:00:00+03:00", ongoing: false };
      await ingest(c, { geofences: [{ id: 9003, name: "PORT - TERMINAL 2" }], visits: [visit] });
      await ingest(c, { geofences: [{ id: 9003, name: "PORT - TERMINAL 2" }], visits: [visit] });
      await c.query("reset role");
      const { rows } = await c.query(`select site_type from public.site_visits where truck_id = $1 and geofence_id = 9003`, [truck]);
      expect(rows).toEqual([{ site_type: "loading" }]);
    });
  });

  it("a site the name rule calls 'other' is recorded once it has a type set by hand", async () => {
    await asService(async (c) => {
      await ingest(c, { geofences: [{ id: 9004, name: "malaba test" }] });
      await c.query("reset role");
      await c.query(`update public.gps_geofences set site_type = 'border', type_locked = true where wialon_id = 9004`);
      await c.query("set local role service_role");
      await ingest(c, { visits: [{ unit: "93000001", geofence_id: 9004, geofence_name: "malaba test",
        arrived_at: "2026-12-15T12:00:00+03:00", left_at: "2026-12-15T13:00:00+03:00", ongoing: false }] });
      await c.query("reset role");
      const { rows } = await c.query(`select site_type from public.site_visits where geofence_id = 9004`);
      expect(rows).toEqual([{ site_type: "border" }]);
    });
  });

  it("GPS sync tables are not audited; people's GPS site links still are", async () => {
    const { rows } = await pool.query(
      `select c.relname from pg_trigger t join pg_class c on c.oid = t.tgrelid
        where t.tgname = 'audit' and c.relname in ('gps_daily','site_visits','gps_events','gps_last_position','gps_sync_log','gps_geofences','client_geofences')
        order by 1`,
    );
    expect(rows.map((r) => r.relname)).toEqual(["client_geofences", "gps_geofences"]);
  });

  it("nobody signed in can read the undo copy", async () => {
    const { rows } = await pool.query(`select has_table_privilege('authenticated', 'app.site_type_undo', 'select') ok`);
    expect(rows[0].ok).toBe(false);
  });
});
