import type { PoolClient } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { addTruck, pool } from "./helpers";

// Site visits stuck as "ongoing" (fix 19/12): a newer run that saw the truck leave closes the visit.
const T: Record<string, string> = {};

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
  c.query(`select public.gps_ingest($1::jsonb) as r`, [JSON.stringify(p)]).then((x) => x.rows[0].r);
const run = (from: string, to: string, units = ["91000302"]) => ({
  run: { mode: "today", from, to },
  daily: units.map((unit) => ({ unit, date: from.slice(0, 10) })),
});
const v = (a: string, b: string, ongoing: boolean, unit = "91000302") =>
  ({ unit, geofence_id: 5, geofence_name: "INLAND DRY PORT - Naivasha", arrived_at: a, left_at: b, ongoing });
const visits = (c: PoolClient, truck: string) =>
  c.query(`select to_char(arrived_at at time zone 'Africa/Nairobi', 'DD HH24:MI:SS') a,
                  to_char(left_at at time zone 'Africa/Nairobi', 'DD HH24:MI:SS') l, hours, ongoing
             from public.site_visits where truck_id = $1 order by arrived_at`, [truck]).then((x) => x.rows);

beforeAll(async () => {
  for (const [p, u] of [["KGQ301A", "91000301"], ["KGQ302A", "91000302"]]) {
    T[p] = await addTruck(p, "naivasha");
    await pool.query(`update public.trucks set wialon_unit_id = $2 where id = $1`, [T[p], u]);
  }
});

describe("GPS visits: ongoing is cleared", () => {
  it("a newer run that saw the truck leave a little before the last run time closes the visit", async () => {
    await asService(async (c) => {
      await ingest(c, { ...run("2026-12-14T00:00:00+03:00", "2026-12-14T18:05:03+03:00"),
        visits: [v("2026-12-14T11:28:49+03:00", "2026-12-14T18:05:02+03:00", true)] });
      await ingest(c, { ...run("2026-12-14T00:00:00+03:00", "2026-12-14T19:05:03+03:00"),
        visits: [v("2026-12-14T11:28:49+03:00", "2026-12-14T18:04:30+03:00", false)] });
      expect(await visits(c, T.KGQ302A)).toEqual([{ a: "14 11:28:49", l: "14 18:04:30", hours: "6.59", ongoing: false }]);
    });
  });

  it("a visit the next run no longer reports is closed, then the short piece is removed", async () => {
    await asService(async (c) => {
      await ingest(c, { ...run("2026-12-15T00:00:00+03:00", "2026-12-15T00:04:20+03:00"),
        visits: [v("2026-12-15T00:00:14+03:00", "2026-12-15T00:04:14+03:00", true)] });
      expect((await visits(c, T.KGQ302A))[0].ongoing).toBe(true);
      await ingest(c, run("2026-12-15T00:00:00+03:00", "2026-12-15T01:04:20+03:00"));
      // closed, and as a piece under 15 minutes that ended over an hour before the run, removed
      expect(await visits(c, T.KGQ302A)).toEqual([]);
    });
  });

  it("midnight: the new day's first piece doesn't stay as a stuck duplicate", async () => {
    await asService(async (c) => {
      // 23:05 run: inside; 00:05 run (new day): inside; 00:30 full run of yesterday; 01:05 run: still inside
      await ingest(c, { ...run("2026-12-15T00:00:00+03:00", "2026-12-15T23:04:00+03:00"),
        visits: [v("2026-12-15T20:00:00+03:00", "2026-12-15T23:04:00+03:00", true)] });
      await ingest(c, { ...run("2026-12-16T00:00:00+03:00", "2026-12-16T00:04:20+03:00"),
        visits: [v("2026-12-16T00:00:00+03:00", "2026-12-16T00:04:14+03:00", true)] });
      await ingest(c, { ...run("2026-12-15T00:00:00+03:00", "2026-12-15T23:59:59+03:00"),
        visits: [v("2026-12-15T20:00:00+03:00", "2026-12-15T23:59:59+03:00", false)] });
      await ingest(c, { ...run("2026-12-16T00:00:00+03:00", "2026-12-16T01:04:20+03:00"),
        visits: [v("2026-12-16T00:00:00+03:00", "2026-12-16T01:04:14+03:00", true)] });
      await ingest(c, { ...run("2026-12-16T00:00:00+03:00", "2026-12-16T02:04:20+03:00"),
        visits: [v("2026-12-16T00:00:00+03:00", "2026-12-16T01:30:00+03:00", false)] });
      expect(await visits(c, T.KGQ302A)).toEqual([{ a: "15 20:00:00", l: "16 01:30:00", hours: "5.50", ongoing: false }]);
    });
  });

  it("an older run (yesterday's full day) never shortens a visit that goes on past it", async () => {
    await asService(async (c) => {
      await ingest(c, { ...run("2026-12-16T00:00:00+03:00", "2026-12-16T05:00:00+03:00"),
        visits: [v("2026-12-15T20:00:00+03:00", "2026-12-16T05:00:00+03:00", true)] });
      await ingest(c, { ...run("2026-12-15T00:00:00+03:00", "2026-12-15T23:59:59+03:00"),
        visits: [v("2026-12-15T20:00:00+03:00", "2026-12-15T23:59:59+03:00", false)] });
      expect(await visits(c, T.KGQ302A)).toEqual([{ a: "15 20:00:00", l: "16 05:00:00", hours: "9.00", ongoing: true }]);
    });
  });

  it("a truck still inside stays ongoing; a truck the run has no data for is left alone", async () => {
    await asService(async (c) => {
      await ingest(c, { ...run("2026-12-14T00:00:00+03:00", "2026-12-14T18:05:03+03:00", ["91000301", "91000302"]),
        visits: [v("2026-12-14T11:00:00+03:00", "2026-12-14T18:05:00+03:00", true),
                 v("2026-12-14T12:00:00+03:00", "2026-12-14T18:05:00+03:00", true, "91000301")] });
      // next run: 302 still inside; no data at all for 301
      await ingest(c, { ...run("2026-12-14T00:00:00+03:00", "2026-12-14T19:05:03+03:00"),
        visits: [v("2026-12-14T11:00:00+03:00", "2026-12-14T19:05:00+03:00", true)] });
      expect(await visits(c, T.KGQ302A)).toEqual([{ a: "14 11:00:00", l: "14 19:05:00", hours: "8.08", ongoing: true }]);
      expect((await visits(c, T.KGQ301A))[0].ongoing).toBe(true);
    });
  });
});
