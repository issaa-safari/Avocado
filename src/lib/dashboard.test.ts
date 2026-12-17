import { describe, expect, it } from "vitest";
import { flagCounts, idleText, niceScale, parseRange, rangeStart } from "./dashboard";

describe("dashboard helpers", () => {
  it("counts flags", () => {
    expect(flagCounts([{ flags: ["idle"] }, { flags: ["idle", "no_shift_report"] }, { flags: ["moving_unallocated"] }, { flags: [] }])).toEqual({
      no_shift_report: 1,
      allocated_zero_trips: 0,
      trips_not_allocated: 0,
      moving_unallocated: 1,
      on_road: 0,
      idle: 2,
    });
  });
  it("says how long a truck has been idle", () => {
    expect(idleText({ idle_days: 3, last_active: "2026-12-03" })).toBe("Idle 3 days");
    expect(idleText({ idle_days: null, last_active: null })).toBe("No work on record");
  });
  it("ranges end on the chosen day", () => {
    expect(parseRange("30")).toBe(30);
    expect(parseRange("1000")).toBe(14);
    expect(rangeStart("2026-12-06", 7)).toBe("2026-11-30");
  });
  it("picks round axis numbers", () => {
    expect(niceScale(0)).toEqual({ top: 1, ticks: [0, 1] });
    expect(niceScale(7)).toEqual({ top: 8, ticks: [0, 2, 4, 6, 8] });
    expect(niceScale(37)).toEqual({ top: 40, ticks: [0, 10, 20, 30, 40] });
    expect(niceScale(130)).toEqual({ top: 150, ticks: [0, 50, 100, 150] });
  });
});
