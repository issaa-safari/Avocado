import { describe, expect, it } from "vitest";
import {
  addNightKm,
  coveringZones,
  dayBounds,
  hours,
  nairobiDate,
  nightIntervals,
  num,
  outsideGeofences,
  parseDay,
  time,
  type Row,
} from "../../supabase/functions/_shared/wialon-parse";

// Shapes as Wialon returned them for 13/12/2026 (trimmed).
const U = new Map([["KDK 105Z", "30660270"], ["KDW 371T", "30083014"]]);
const Z = new Map([["PORT - TERMINAL", 3], ["CUST - APEX Coil", 7]]);
const t = (v: number) => ({ t: "x", v, y: -4.04, x: 39.63, u: 30660270 });

describe("Wialon cells", () => {
  it("reads km, speeds, durations and times", () => {
    expect(num("21.35 km")).toBe(21.35);
    expect(num({ t: "39 km/h", y: -4, x: 39 })).toBe(39);
    expect(num("-----")).toBe(0);
    expect(hours("3:31:53")).toBeCloseTo(3.5314, 3);
    expect(hours("2 days 1:00:00")).toBe(49);
    expect(hours("-----")).toBe(0);
    expect(time({ t: "2026-12-13 02:19:51", v: 1797117591 })).toBe("2026-12-12T23:19:51.000Z");
    expect(time("-----")).toBeNull();
  });

  it("Nairobi days and night intervals", () => {
    expect(dayBounds("2026-12-13").from).toBe(Date.UTC(2026, 11, 12, 21) / 1000);
    expect(nairobiDate(new Date("2026-12-13T21:30:00Z"))).toBe("2026-12-14");
    expect(nairobiDate(new Date("2026-12-13T21:30:00Z"), -1)).toBe("2026-12-13");
    const { from } = dayBounds("2026-12-13");
    expect(nightIntervals("2026-12-13", from + 10 * 3600)).toEqual([{ from, to: from + 5 * 3600 - 1 }]);
    expect(nightIntervals("2026-12-13", from + 86399)).toHaveLength(2);
  });

  it("a stop is outside geofences unless half of it was inside one", () => {
    expect(outsideGeofences({ from: 0, to: 100 }, [{ from: 0, to: 60 }])).toBe(false);
    expect(outsideGeofences({ from: 0, to: 100 }, [{ from: 0, to: 30 }])).toBe(true);
  });
});

describe("parseDay", () => {
  const gen: Row[] = [
    { c: ["4", "KDK 105Z", "21.35 km", "3:31:53", "23:57:28", { t: "39 km/h", y: -4, x: 39 }] },
    { c: ["9", "UNKNOWN 1", "5 km", "1:00:00", "1:00:00", "40 km/h"] },
  ];
  const trips: Row[] = [{ c: ["4", "KDK 105Z", t(1797117591), t(1797190660)] }];
  const zones: Row[] = [
    {
      c: ["4", "KDK 105Z", "", "", "", ""],
      r: [
        { c: ["4.1", "KDK 105Z", "PORT - TERMINAL", t(1797117591), t(1797145440), "7:42:22"] },
        { c: ["4.2", "KDK 105Z", "Outside geofences", "-----", "-----", "0:00:00"] },
        { c: ["4.3", "KDK 105Z", "New geofence", t(1797189000), t(1797195489), "1:48:09"] },
      ],
    },
  ];
  const stays: Row[] = [
    {
      c: ["4", "KDK 105Z"],
      r: [
        { c: ["4.1", "KDK 105Z", t(1797118000), t(1797140000), "6:06:40", { t: "Port", y: -4, x: 39 }] }, // inside the port
        { c: ["4.2", "KDK 105Z", t(1797150000), t(1797160000), "2:46:40", { t: "Moi Avenue, Mombasa", y: -4.05, x: 39.65 }] },
      ],
    },
  ];
  const speeds: Row[] = [
    {
      c: ["28", "KDW 371T"],
      r: [{ c: ["28.1", "KDW 371T", t(1797151035), { t: "Naivasha Rd", y: -0.92, x: 36.52 }, "0:02:40", { t: "99 km/h" }, "80 km/h"] }],
    },
  ];
  const night = new Map<string, number>();
  addNightKm(night, [{ c: ["4", "KDK 105Z", "4.25 km"] }], U);
  addNightKm(night, [{ c: ["4", "KDK 105Z", "1.1 km"] }], U);
  const end = dayBounds("2026-12-13").to;
  const p = parseDay("2026-12-13", [gen, trips, zones, stays, speeds], night, U, Z, { to: end, now: end + 3600 });

  it("one daily row per known unit", () => {
    expect(p.daily).toEqual([
      {
        unit: "30660270", date: "2026-12-13", km: 21.35, driving_hours: 3.53, engine_hours: 23.96, idle_hours: 20.43,
        max_speed: 39, first_move: "2026-12-12T23:19:51.000Z", last_move: "2026-12-13T19:37:40.000Z", night_km: 5.4,
      },
    ]);
  });

  it("visits only for known geofences; finished when the window is in the past", () => {
    expect(p.visits).toEqual([
      { unit: "30660270", geofence_id: 3, geofence_name: "PORT - TERMINAL", arrived_at: "2026-12-12T23:19:51.000Z",
        left_at: "2026-12-13T07:04:00.000Z", ongoing: false },
    ]);
  });

  it("long stops outside geofences and speeding events", () => {
    expect(p.events.map((e) => [e.kind, e.place, e.max_speed ?? null])).toEqual([
      ["long_stop", "Moi Avenue, Mombasa", null],
      ["speeding", "Naivasha Rd", 99],
    ]);
    expect(p.events[1].ended_at).toBe(new Date((1797151035 + 160) * 1000).toISOString());
  });
});

describe("coveringZones (30-minute stops)", () => {
  it("lists the sites that cover half the stop or more", () => {
    const stop = { from: 1000, to: 2800 };
    const spans = [
      { id: 7, from: 0, to: 5000 }, // whole stop
      { id: 8, from: 2000, to: 2500 }, // 28%
      { id: 9, from: 1000, to: 1500 },
      { id: 9, from: 2400, to: 2900 }, // 500 + 400 = 50%
    ];
    expect(coveringZones(stop, spans)).toEqual([7, 9]);
    expect(coveringZones(stop, [])).toEqual([]);
  });
});
