import type { PoolClient } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { as, asFails, createUser, pool } from "./helpers";

// Geofence gaps (17/12): the GPS sync stores geofence shapes; places can be marked "ignore"
// by people who can open the page (dashboard or users), with RLS and the audit log.
let manager: string, clerk: string;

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
const ingest = (c: PoolClient, p: unknown) => c.query(`select public.gps_ingest($1::jsonb) as r`, [JSON.stringify(p)]);
const shapeOf = (c: PoolClient, id: number) =>
  c.query(`select shape, lat, lon, radius_m, points from public.gps_geofences where wialon_id = $1`, [id]).then((r) => r.rows[0]);

beforeAll(async () => {
  manager = await createUser("manager", null, "Manager Gaps");
  clerk = await createUser("clerk", "mombasa", "Clerk Gaps");
});

describe("geofence shapes from the GPS sync", () => {
  it("stores a circle and a polygon, keeps them on a run without shapes, and updates a changed one", async () => {
    await asService(async (c) => {
      await ingest(c, {
        geofences: [
          { id: 9101, name: "ICD - Embakasi (loading)", shape: "circle", lat: -1.3376, lon: 36.8798, radius_m: 100 },
          { id: 9102, name: "CUST - APEX Coil", shape: "polygon", lat: -1.44088, lon: 36.98617, radius_m: null,
            points: [[-1.43904, 36.98555], [-1.44139, 36.98435], [-1.44273, 36.98798]] },
        ],
      });
      expect(await shapeOf(c, 9101)).toEqual({ shape: "circle", lat: -1.3376, lon: 36.8798, radius_m: 100, points: null });
      expect((await shapeOf(c, 9102)).points).toHaveLength(3);

      // an older sync that sends names only keeps the shapes
      await ingest(c, { geofences: [{ id: 9101, name: "ICD - Embakasi (loading)" }] });
      expect((await shapeOf(c, 9101)).radius_m).toBe(100);

      // the geofence made bigger in Wialon
      await ingest(c, { geofences: [{ id: 9101, name: "ICD - Embakasi (loading)", shape: "circle", lat: -1.3378, lon: 36.8795, radius_m: 450 }] });
      expect(await shapeOf(c, 9101)).toMatchObject({ lat: -1.3378, radius_m: 450 });
    });
  });

  it("refuses an unknown shape type", async () => {
    await asService(async (c) => {
      await expect(ingest(c, { geofences: [{ id: 9103, name: "X", shape: "square", lat: 0, lon: 0 }] })).rejects.toThrow(/check/);
    });
  });
});

describe("ignored gaps", () => {
  const add = `insert into public.gps_gap_ignores (lat, lon, radius_m, reason) values (-1.3516, 36.8989, 300, 'fuel station') returning id, created_by`;

  it("a manager can ignore a place and bring it back; it is audited", async () => {
    await as(manager, async (c) => {
      const { rows } = await c.query(add);
      expect(rows[0].created_by).toBe(manager);
      await c.query("reset role");
      const audit = await c.query(`select count(*)::int as n from public.audit_log where table_name = 'gps_gap_ignores' and row_id = $1`, [rows[0].id]);
      expect(audit.rows[0].n).toBe(1);
      await c.query("set local role authenticated");
      const del = await c.query(`delete from public.gps_gap_ignores where id = $1`, [rows[0].id]);
      expect(del.rowCount).toBe(1);
    });
  });

  it("a clerk can read but not add or remove", async () => {
    expect(await asFails(clerk, add)).toMatch(/row-level security/);
    const { rows } = await pool.query(
      `insert into public.gps_gap_ignores (lat, lon, reason, created_by) values (-1.35, 36.9, 'test', $1) returning id`, [manager]);
    await as(clerk, async (c) => {
      expect((await c.query(`select id from public.gps_gap_ignores where id = $1`, [rows[0].id])).rowCount).toBe(1);
      expect((await c.query(`delete from public.gps_gap_ignores where id = $1`, [rows[0].id])).rowCount).toBe(0);
    });
    await pool.query(`delete from public.gps_gap_ignores where id = $1`, [rows[0].id]);
  });

  it("needs a reason and a sensible radius", async () => {
    expect(await asFails(manager, `insert into public.gps_gap_ignores (lat, lon, reason) values (-1.35, 36.9, ' ')`)).toMatch(/check/);
    expect(await asFails(manager, `insert into public.gps_gap_ignores (lat, lon, radius_m, reason) values (-1.35, 36.9, 5000, 'far')`)).toMatch(/check/);
  });

  it("can't be added for someone else", async () => {
    expect(await asFails(manager, `insert into public.gps_gap_ignores (lat, lon, reason, created_by) values (-1.35, 36.9, 'x y', $1)`, [clerk])).toMatch(/row-level security/);
  });
});
