import { describe, expect, it } from "vitest";
import {
  duplicates,
  edgeMetres,
  findGaps,
  gapStops,
  goneFromWialon,
  groupStops,
  knownSiteIds,
  metres,
  newRadius,
  suggestionText,
  suggestFix,
  type GapGeofence,
  type GapStop,
} from "./geofence-gaps";
import { zoneShape } from "../../supabase/functions/_shared/wialon-parse";

// Shapes as Wialon had them on 17/12/2026.
const geo = (g: Partial<GapGeofence> & Pick<GapGeofence, "wialon_id" | "name" | "type">): GapGeofence => ({
  locked: false, shape: null, lat: null, lon: null, radius_m: null, points: null, ...g,
});
const ICD = geo({ wialon_id: 28, name: "ICD - Embakasi (loading)", type: "loading", shape: "circle", lat: -1.3376, lon: 36.8798, radius_m: 100 });
const NFT = geo({
  wialon_id: 6, name: "NFT YARD", type: "yard", locked: true, shape: "polygon", lat: -1.35569, lon: 36.89526,
  points: [[-1.35421, 36.8963], [-1.35228, 36.89393], [-1.35419, 36.892], [-1.35909, 36.89615], [-1.35698, 36.89852]],
});
const WB_SMALL = geo({ wialon_id: 8, name: "Mlolongo Weigh Bridge", type: "other", shape: "circle", lat: -1.38943, lon: 36.93665, radius_m: 210 });
const WB_BIG = geo({ wialon_id: 15, name: "WEIGHBRIDGE - Mlolongo", type: "other", shape: "circle", lat: -1.38881, lon: 36.93731, radius_m: 600 });
const NAIROBI = geo({ wialon_id: 43, name: "Nairobi", type: "other", shape: "circle", lat: -1.3, lon: 36.85, radius_m: 30000 });
const GEOFENCES = [ICD, NFT, WB_SMALL, WB_BIG, NAIROBI];

let n = 0;
const stop = (plate: string, lat: number, lon: number, minutes: number, ids: number[] | null = [], start = "2026-12-17T09:00:00Z"): GapStop => ({
  truck_id: `t-${plate}`, plate, started_at: start,
  ended_at: new Date(Date.parse(start) + minutes * 60000).toISOString(), minutes, lat, lon, place: `Old Mombasa Road, Nairobi #${n++}`, geofence_ids: ids,
});

describe("geometry", () => {
  it("measures metres and the distance to a geofence's edge", () => {
    expect(metres({ lat: -1.3376, lon: 36.8798 }, { lat: -1.3376, lon: 36.8808 })).toBeCloseTo(111, 0);
    expect(edgeMetres(ICD, { lat: -1.3376, lon: 36.8798 })).toBeCloseTo(-100, 0);
    // KDQ912P waited here 10 h on 15/12: about 300 m outside the ICD circle
    expect(edgeMetres(ICD, { lat: -1.33335, lon: 36.87734 })!).toBeGreaterThan(300);
    expect(edgeMetres(NFT, { lat: -1.35554, lon: 36.89457 })!).toBeLessThan(0);
    // the spot east of NFT yard where trucks wait on Old Mombasa Road
    expect(edgeMetres(NFT, { lat: -1.3516, lon: 36.8989 })!).toBeGreaterThan(300);
    expect(edgeMetres(geo({ wialon_id: 1, name: "x", type: "yard" }), { lat: 0, lon: 0 })).toBeNull();
  });
});

describe("which stops are gaps", () => {
  it("uses Job control's known sites: weighbridges (other) and Nairobi don't count", () => {
    expect([...knownSiteIds(GEOFENCES)].sort((a, b) => a - b)).toEqual([6, 28]);
  });

  it("keeps 30-min stops outside known sites, and long stops only where no 30-min stop overlaps", () => {
    const known = knownSiteIds(GEOFENCES);
    const inside = stop("KDX570R", -1.3555, 36.8945, 120, [6]);
    const atWeighbridge = stop("KDX573S", -1.38883, 36.93754, 65, [8, 15]);
    const outside = stop("KDK106Z", -1.3509, 36.89959, 85, []);
    const longDup = stop("KDK106Z", -1.3509, 36.89959, 130, null, "2026-12-17T08:30:00Z");
    const longOnly = stop("KDX562R", -1.35105, 37.00675, 834, null, "2026-12-16T23:10:00Z");
    expect(gapStops([inside, atWeighbridge, outside], [longDup, longOnly], known).map((s) => s.plate)).toEqual(["KDX573S", "KDK106Z", "KDX562R"]);
  });
});

describe("grouping", () => {
  it("chains stops within 300 m into one place and keeps far ones apart", () => {
    const g = groupStops([
      { lat: -1.35216, lon: 36.89834 },
      { lat: -1.35095, lon: 36.89949 }, // 185 m from the first
      { lat: -1.3497, lon: 36.9006 }, // 185 m further: same place by chaining
      { lat: -1.33447, lon: 36.87782 }, // ICD road: another place
    ]);
    expect(g.map((x) => x.length).sort()).toEqual([1, 3]);
  });

  it("suggests a radius from the spread, within limits", () => {
    expect(newRadius(0)).toBe(100);
    expect(newRadius(180)).toBe(250);
    expect(newRadius(5000)).toBe(1000);
  });
});

describe("findGaps", () => {
  const stops = [
    // Old Mombasa Road east of NFT: 3 trucks
    stop("KDX565R", -1.35234, 36.89842, 106),
    stop("KDK106Z", -1.3509, 36.89959, 85),
    stop("KDX071S", -1.35121, 36.899, 114),
    // ICD queue just outside the 100 m circle: 2 trucks
    stop("KDX577R", -1.33385, 36.87824, 114),
    stop("KDX561S", -1.33396, 36.87836, 120),
    // Mlolongo weighbridge (type other)
    stop("KDX575R", -1.38874, 36.93752, 61, [8, 15]),
    // one-off 40 min stop by one truck: left out
    stop("KDX569R", -1.30918, 36.85967, 40),
  ];
  const r = findGaps({
    stops,
    longStops: [],
    geofences: GEOFENCES,
    ignores: [],
    positions: [{ truck_id: "t-KDX565R", plate: "KDX565R", lat: -1.35234, lon: 36.89842, speed: 0, at: "2026-12-17T13:00:00Z" }],
  });

  it("ranks places by truck-hours and suggests the fix", () => {
    expect(r.gaps.map((g) => g.suggestion.kind)).toEqual(["bigger", "bigger", "type"]);
    const [nft, icd, wb] = r.gaps;
    expect(nft.trucks).toEqual(["KDK106Z", "KDX071S", "KDX565R"]);
    expect(nft.hours).toBeCloseTo(5.1, 1);
    expect(nft.suggestion).toMatchObject({ kind: "bigger", geofence: "NFT YARD" });
    expect(nft.now).toEqual(["KDX565R"]);
    expect(icd.suggestion).toMatchObject({ kind: "bigger", geofence: "ICD - Embakasi (loading)" });
    expect(icd.suggestion.kind === "bigger" && icd.suggestion.radius).toBeGreaterThanOrEqual(450);
    expect(wb.suggestion).toMatchObject({ kind: "type", geofence: "WEIGHBRIDGE - Mlolongo" });
    expect(r.gaps.some((g) => g.trucks.includes("KDX569R"))).toBe(false);
  });

  it("a place far from every known site is a new geofence", () => {
    const x = findGaps({ stops: [stop("KDV655V", -1.44779, 37.00522, 427)], longStops: [], geofences: GEOFENCES, ignores: [], positions: [] });
    expect(x.gaps[0].suggestion).toEqual({ kind: "new", radius: 100 });
    expect(suggestionText(x.gaps[0].suggestion)).toBe("New geofence, about 100 m radius");
  });

  it("moves an ignored place to the ignored list", () => {
    const ignore = { id: "i1", lat: -1.3516, lon: 36.8989, radius_m: 400, reason: "fuel station", created_at: "2026-12-17T10:00:00Z", by: "Issa" };
    const x = findGaps({ stops, longStops: [], geofences: GEOFENCES, ignores: [ignore], positions: [] });
    expect(x.gaps).toHaveLength(2);
    expect(x.ignored.map((g) => g.ignored?.reason)).toEqual(["fuel station"]);
  });

  it("still works before shapes are synced (no distances; the weighbridge is known from the stops)", () => {
    const bare = GEOFENCES.map((g) => ({ ...g, shape: null, lat: null, lon: null, radius_m: null, points: null }));
    const x = findGaps({ stops, longStops: [], geofences: bare, ignores: [], positions: [] });
    expect(x.gaps.map((g) => g.suggestion.kind)).toEqual(["new", "new", "type"]);
    expect(x.gaps.every((g) => g.nearest == null)).toBe(true);
  });
});

describe("geofence checks", () => {
  it("finds a geofence lying inside another, but not Nairobi or ones set aside", () => {
    const setAside = geo({ wialon_id: 36, name: "Cyst EPZA", type: "other", locked: true, shape: "circle", lat: -1.3376, lon: 36.8798, radius_m: 50 });
    expect(duplicates([...GEOFENCES, setAside])).toEqual([{ inner: "Mlolongo Weigh Bridge", outer: "WEIGHBRIDGE - Mlolongo" }]);
  });

  it("lists geofences Wialon no longer sends, only once shapes have been synced", () => {
    const gone = geo({ wialon_id: 31, name: "Port Kilindini Road", type: "loading", locked: true });
    expect(goneFromWialon([ICD, gone])).toEqual(["Port Kilindini Road"]);
    expect(goneFromWialon([gone])).toEqual([]);
  });
});

describe("zoneShape (GPS sync)", () => {
  it("turns Wialon circles and polygons into what gps_ingest stores", () => {
    expect(zoneShape({ id: 28, n: "ICD - Embakasi (loading)", t: 3, w: 100, p: [{ x: 36.879801, y: -1.337604, r: 100 }] })).toEqual({
      id: 28, name: "ICD - Embakasi (loading)", shape: "circle", lat: -1.3376, lon: 36.8798, radius_m: 100,
    });
    const poly = zoneShape({
      id: 27, n: "CUST - APEX Coil", t: 2, w: 0,
      p: [{ x: 36.98555, y: -1.43904 }, { x: 36.98435, y: -1.44139 }, { x: 36.98798, y: -1.44273 }],
      b: { min_x: 36.98435, min_y: -1.44273, max_x: 36.98798, max_y: -1.43904, cen_x: 36.986165, cen_y: -1.440885 },
    });
    expect(poly).toMatchObject({ shape: "polygon", lat: -1.44088, lon: 36.98617, radius_m: null });
    expect((poly as { points: number[][] }).points[0]).toEqual([-1.43904, 36.98555]);
    expect(zoneShape({ id: 1, n: "empty", t: 2, w: 0, p: [] })).toEqual({ id: 1, name: "empty" });
  });
});

describe("never a negative size", () => {
  const yard = { wialon_id: 900, name: "NFT YARD", type: "yard", locked: false, shape: "circle" as const, lat: -1.35, lon: 36.9, radius_m: 300, points: null };
  it("a place already inside a known geofence: check its shape, not 'bigger by -120 m'", () => {
    const r = suggestFix({ lat: -1.35, lon: 36.9005 }, 60, [yard], new Set([900]));
    expect(r.suggestion).toEqual({ kind: "bigger", geofence: "NFT YARD", metres: 0, radius: null, inside: true });
    expect(suggestionText(r.suggestion)).toBe("Inside NFT YARD: check its shape in Wialon");
    expect(r.nearest).toEqual({ name: "NFT YARD", metres: 0 });
  });
  it("a place just outside still says how much bigger, never below 0", () => {
    const r = suggestFix({ lat: -1.35, lon: 36.9037 }, 40, [yard], new Set([900]));
    expect(r.suggestion.kind).toBe("bigger");
    if (r.suggestion.kind === "bigger") {
      expect(r.suggestion.inside).toBeUndefined();
      expect(r.suggestion.metres).toBeGreaterThan(0);
    }
  });
});
