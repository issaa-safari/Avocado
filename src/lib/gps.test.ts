import { describe, expect, it } from "vitest";
import { allocationFlags, arrivalSuggestion, gpsLine, shiftWindow, siteName, visitsText, waitingText } from "./gps";
import { monthRange } from "./gps-data";
import { statementCells, statementFileName, statementTotals } from "./statement";

const T = [
  { id: "a", plate: "KDX001A", base_id: "mombasa", gps: true },
  { id: "b", plate: "KDX002B", base_id: "mombasa", gps: true },
  { id: "c", plate: "KDX003C", base_id: "nairobi", gps: true },
  { id: "d", plate: "KDX004D", base_id: "mombasa", gps: false },
];

describe("allocation GPS flags", () => {
  const base = { date: "2026-12-14", today: "2026-12-14", base: "mombasa", trucks: T };
  const km = new Map([["a", 0.4], ["b", 54], ["c", 80]]);

  it("allocated under 2 km only from 12:00 today; moving over 20 km with no allocation (this base)", () => {
    const morning = allocationFlags({ ...base, hour: 10, allocatedHere: new Set(["a"]), allocatedAnywhere: new Set(["a"]), km });
    expect(morning).toEqual({ idle: [], unallocated: [{ plate: "KDX002B", km: 54 }] });
    const noon = allocationFlags({ ...base, hour: 12, allocatedHere: new Set(["a"]), allocatedAnywhere: new Set(["a"]), km });
    expect(noon.idle).toEqual([{ plate: "KDX001A", km: 0.4 }]);
  });

  it("allocated at another base counts as allocated; past days check all day; future days nothing", () => {
    const past = allocationFlags({ ...base, date: "2026-12-13", hour: 1, allocatedHere: new Set(["a"]), allocatedAnywhere: new Set(["a", "b"]), km });
    expect(past).toEqual({ idle: [{ plate: "KDX001A", km: 0.4 }], unallocated: [] });
    const future = allocationFlags({ ...base, date: "2026-12-15", hour: 13, allocatedHere: new Set(["a"]), allocatedAnywhere: new Set(), km });
    expect(future).toEqual({ idle: [], unallocated: [] });
  });
});

describe("GPS text", () => {
  it("waiting time like the brief", () => {
    expect(waitingText({ plate: "KDX565S", site: "ROOFINGS ROLLING MILLS, UG", hours: 7.5, over: 4.5 })).toBe(
      "KDX565S at Roofings Rolling Mills: 7.5 h, 4.5 h over",
    );
    expect(waitingText({ plate: "KDX565S", site: "Roofings", hours: 5, over: 2, ongoing: true })).toBe("KDX565S at Roofings: 5.0 h so far, 2.0 h over");
  });

  it("site names", () => {
    expect(siteName("CUST - APEX Coil")).toBe("APEX Coil");
    expect(siteName("Cust EPZA")).toBe("EPZA");
    expect(siteName("NFT YARD")).toBe("NFT YARD");
    expect(siteName("CUST - MAVUNO")).toBe("Mavuno");
  });

  it("km and last position", () => {
    const now = new Date("2026-12-14T12:00:00Z");
    expect(gpsLine({ km: 23.4, at: "2026-12-14T11:50:00Z", place: "Moi Avenue, Mombasa, Kenya", speed: 0 }, true, now)).toBe(
      "23.4 km today · Moi Avenue, Mombasa at 14:50",
    );
    expect(gpsLine({ km: 120.6, at: "2026-12-14T11:50:00Z", place: "A104", speed: 62 }, true, now)).toBe("121 km today · moving 62 km/h near A104 at 14:50");
    expect(gpsLine({ km: 5 }, false, now)).toBe("5 km");
    expect(gpsLine(undefined, true, now)).toBeNull();
  });

  it("shift windows in Nairobi time", () => {
    expect(shiftWindow("2026-12-14", "1st")).toEqual({ from: "2026-12-14T03:00:00.000Z", to: "2026-12-14T12:00:00.000Z" });
    expect(shiftWindow("2026-12-14", "3rd")).toEqual({ from: "2026-12-14T20:00:00.000Z", to: "2026-12-15T02:30:00.000Z" });
    expect(shiftWindow("2026-12-14", "Day")).toEqual({ from: "2026-12-13T21:00:00.000Z", to: "2026-12-14T21:00:00.000Z" });
  });

  it("visits during a shift and the arrival suggestion", () => {
    const now = new Date("2026-12-14T12:00:00Z");
    const v = [
      { site: "PORT - TERMINAL", type: "yard", arrived_at: "2026-12-14T03:10:00Z", left_at: "2026-12-14T06:40:00Z", ongoing: false },
      { site: "CUST - APEX Coil", type: "customer", arrived_at: "2026-12-14T07:05:00Z", left_at: "2026-12-14T11:55:00Z", ongoing: true },
      { site: "BORDER - Busia", type: "border", arrived_at: "2026-12-14T09:00:00Z", left_at: "2026-12-14T09:30:00Z", ongoing: false },
    ];
    expect(visitsText(v.slice(0, 2), now)).toBe("PORT - Terminal 06:10–09:40 · APEX Coil from 10:05");
    expect(arrivalSuggestion(v)?.site).toBe("CUST - APEX Coil");
    expect(arrivalSuggestion([])).toBeNull();
  });
});

describe("waiting-time statement", () => {
  const extra = { status: "job" as const, role: "site" as const, insideSite: null, jobFiles: [], truck_id: "t", geofence_id: 1, arrived_date: "2026-12-13" };
  const rows = [
    { id: "1", plate: "KDX565S", base_id: null, site: "ROOFINGS ROLLING MILLS, UG", client: "Roofings", arrived_at: "2026-12-13T05:00:00Z", left_at: "2026-12-13T12:30:00Z", hours: 7.5, free_hours: 3, over: 4.5, ongoing: false, ...extra },
    { id: "2", plate: "KDW380T", base_id: null, site: "ROOFINGS ROLLING MILLS, UG", client: "Roofings", arrived_at: "2026-12-14T05:00:00Z", left_at: "2026-12-14T07:00:00Z", hours: 2, free_hours: 3, over: 0, ongoing: true, ...extra },
  ];
  it("totals, cells and file name", () => {
    expect(statementTotals(rows)).toEqual({ visits: 2, hours: 9.5, over: 4.5, visitsOver: 1 });
    expect(statementCells(rows)[1]).toMatchObject({ site: "Roofings Rolling Mills", left_at: null, over: 0, where: "Gate / yard", whose: "Roofings" });
    expect(statementCells([{ ...rows[0], client: null, status: "client_to_confirm", role: "queue" }])[0]).toMatchObject({ where: "Queue", whose: "Client to confirm" });
    expect(statementFileName({ client: "Roofings Group (UG)", month: "2026-12" }, "pdf")).toBe("waiting-time-roofings-group-ug-2026-12.pdf");
  });
  it("month range", () => {
    expect(monthRange("2026-12")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(monthRange("2027-02")).toEqual({ from: "2027-02-01", to: "2027-02-28" });
  });
});
