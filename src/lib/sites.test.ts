import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { VISIT_STATUS, areaM2, boundingCircle, distanceM, nameKey, siteChecks, type Geofence } from "./sites";

const circle = (id: number, name: string, lat: number, lon: number, r: number, type = "customer"): Geofence =>
  ({ wialon_id: id, name, site_type: type, shape: "circle", lat, lon, radius_m: r, points: null });

describe("sizes and distances", () => {
  it("measures circles and polygons like the database", () => {
    expect(Math.round(areaM2({ shape: "circle", radius_m: 100, points: null })!)).toBe(31416);
    const sq = areaM2({ shape: "polygon", radius_m: null, points: [[-1, 37], [-1, 37.001], [-1.001, 37.001], [-1.001, 37]] })!;
    expect(sq).toBeGreaterThan(12300);
    expect(sq).toBeLessThan(12400);
    expect(areaM2({ shape: null, radius_m: null, points: null })).toBeNull();
  });
  it("distance and a circle around a polygon", () => {
    expect(Math.round(distanceM([-1, 37], [-1, 37.01]))).toBe(1112);
    const b = boundingCircle({ wialon_id: 1, name: "p", site_type: "yard", shape: "polygon", lat: null, lon: null, radius_m: null, points: [[0, 0], [0, 0.002], [0.002, 0.002], [0.002, 0]] })!;
    expect(b.c).toEqual([0.001, 0.001]);
    expect(Math.round(b.r)).toBe(157);
  });
  it("names ignore CUST, capitals and punctuation", () => {
    expect(nameKey("CUST - EPZA")).toBe(nameKey("Cyst EPZA"));
  });
});

describe("site checks", () => {
  const sites = [
    circle(1, "CUST - Apex Steel Billets Athi River", -1.45, 36.98, 400),
    circle(2, "CUST - MAVUNO", -1.465, 36.98, 100),
    circle(3, "Cust EPZA", -1.40, 36.95, 300),
    circle(4, "Cyst EPZA", -1.40, 36.9501, 300),
    circle(5, "New geofence", -1.0, 36.0, 50, "other"),
    circle(6, "CUST - China Wu Yi Athi River", -1.5, 37.0, 150, "loading"),
    { wialon_id: 7, name: "Port Kilindini Road", site_type: "loading", shape: null, lat: null, lon: null, radius_m: null, points: null } as Geofence,
    circle(8, "KILINDI HABOUR", -4.06, 39.66, 500, "loading"),
  ];
  const checks = siteChecks(sites, [{ geofence_a: 7, geofence_b: 8, visits: 242, last_seen: "2026-12-17T10:00:00Z" }]);
  const of = (k: string) => checks.filter((c) => c.kind === k);

  it("overlaps from visits, with unknown size flagged", () => {
    expect(of("overlap").find((c) => c.ids.join() === "7,8")?.detail).toMatch(/242 times.*Size unknown/);
  });
  it("overlapping shapes say which is smaller", () => {
    expect(of("overlap").find((c) => c.ids.join() === "3,4")?.detail).toMatch(/may overlap/);
  });
  it("does not call far-apart sites overlapping (Apex vs Mavuno, 1.7 km)", () => {
    expect(of("overlap").some((c) => c.ids.join() === "1,2")).toBe(false);
  });
  it("duplicates, unnamed, wrong type, no shape", () => {
    expect(of("duplicate").map((c) => c.ids.join())).toEqual(["3,4"]);
    expect(of("unnamed").map((c) => c.text)).toEqual(["New geofence"]);
    expect(of("wrong_type").map((c) => c.ids[0])).toEqual([6]);
    expect(of("no_shape").map((c) => c.ids[0])).toEqual([7]);
  });
  it("every status the view can return has a label", () => {
    const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261222000100_sites.sql"), "utf8");
    const block = sql.slice(sql.indexOf("when a.renamed then"), sql.indexOf("end as status"));
    const used = [...new Set([...block.matchAll(/(?:then|else) '([a-z_]+)'/g)].map((m) => m[1]))];
    expect(used.length).toBe(10);
    expect(used.filter((u) => !(u in VISIT_STATUS))).toEqual([]);
    expect(Object.keys(VISIT_STATUS).sort()).toEqual([...used].sort());
  });
});
