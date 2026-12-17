import { describe, expect, it } from "vitest";
import {
  defaultShift,
  emptyTripLine,
  linePayload,
  bagsPerLoadWarning,
  loadsForBags,
  isOvernight,
  isNilLine,
  effectiveSlot,
  slotLabel,
  nightShiftStarted,
  parseNum,
  summaryText,
  totals,
  tripsAndUnits,
  shiftName,
  shiftsFor,
  shiftKey,
} from "./shift";

// 06/12/2026 in Nairobi (UTC+3)
const at = (hhmm: string, day = "2026-12-06") => new Date(`${day}T${hhmm}:00+03:00`);

describe("rule 7: night shift date", () => {
  it("before 10:00 the default is last night's 3rd shift", () => {
    expect(defaultShift(at("07:30"))).toEqual({ date: "2026-12-05", shift: "3rd" });
    expect(defaultShift(at("00:30"))).toEqual({ date: "2026-12-05", shift: "3rd" });
  });
  it("then today's 1st shift, and from 19:00 today's 2nd", () => {
    expect(defaultShift(at("10:00"))).toEqual({ date: "2026-12-06", shift: "1st" });
    expect(defaultShift(at("18:59"))).toEqual({ date: "2026-12-06", shift: "1st" });
    expect(defaultShift(at("19:45"))).toEqual({ date: "2026-12-06", shift: "2nd" });
  });
  it("the 3rd shift (23:00-05:30) runs past midnight; 1st and 2nd don't", () => {
    expect(["1st", "2nd", "3rd"].filter((s) => isOvernight(s as never))).toEqual(["3rd"]);
  });
  it("tonight's night shift starts at 12:00", () => {
    expect(nightShiftStarted("2026-12-06", at("11:59"))).toBe(false);
    expect(nightShiftStarted("2026-12-06", at("12:00"))).toBe(true);
    expect(nightShiftStarted("2026-12-05", at("07:00"))).toBe(true);
  });
});

describe("rule 8: units", () => {
  it("containers: trips = containers", () => {
    expect(tripsAndUnits("containers", 1, 3)).toEqual({ trips: 3, units: 3 });
    expect(tripsAndUnits("containers", 2, null)).toEqual({ trips: 2, units: 2 });
  });
  it("coils: trips as typed, units = coils", () => {
    expect(tripsAndUnits("coils", 1, 4)).toEqual({ trips: 1, units: 4 });
  });
  it("bags: loads from bags unless trips are typed", () => {
    expect(loadsForBags(1120)).toBe(2);
    expect(loadsForBags(1280)).toBe(2);
    expect(loadsForBags(560)).toBe(1);
    expect(loadsForBags(0)).toBe(0);
    expect(tripsAndUnits("bags", null, 1280)).toEqual({ trips: 2, units: 1280 });
    expect(tripsAndUnits("bags", 3, 1280)).toEqual({ trips: 3, units: 1280 });
  });
});

describe("fertilizer: other bag counts", () => {
  it("asks to check the loads when bags per load are unusual", () => {
    expect(bagsPerLoadWarning(1280, 2)).toBeNull();
    expect(bagsPerLoadWarning(1120, 2)).toBeNull();
    expect(bagsPerLoadWarning(800, 1)).toBe("That is 800 bags per load. Check the loads with the gate passes.");
    expect(bagsPerLoadWarning(900, 2)).toBe("That is 450 bags per load. Check the loads with the gate passes.");
    expect(bagsPerLoadWarning(800, 2)).toBe("That is 400 bags per load. Check the loads with the gate passes.");
    expect(bagsPerLoadWarning(null, 2)).toBeNull();
  });
});

describe("payload and totals", () => {
  it("parses numbers typed on a phone", () => {
    expect(parseNum(" 3 ")).toBe(3);
    expect(parseNum("28,5")).toBe(28.5);
    expect(parseNum("")).toBeNull();
    expect(parseNum("3x")).toBeNaN();
  });
  it("sends junk as -1 so the server refuses it with a message", () => {
    expect(linePayload({ ...emptyTripLine(null), trips: "abc" }).trips).toBe(-1);
  });
  it("bags: trips are left to the database until typed", () => {
    const l = { ...emptyTripLine("bags"), trips: "2", units: "1280" };
    expect(linePayload(l).trips).toBeNull();
    expect(linePayload({ ...l, tripsTyped: true }).trips).toBe(2);
  });
  it("adds up a truck's lines", () => {
    const lines = [
      { ...emptyTripLine("containers"), trips: "1", container_no: "MSCU1" },
      { ...emptyTripLine("containers"), trips: "1", container_no: "MSCU2" },
    ];
    expect(totals(lines)).toEqual({ trips: 2, units: 2, unitType: "containers" });
    expect(summaryText(2, 2, "containers")).toBe("2 trips · 2 containers");
    expect(summaryText(0, null, null)).toBe("NIL");
    expect(summaryText(1, 4, "coils")).toBe("1 trip · 4 coils");
    expect(summaryText(2, 1280, "bags")).toBe("2 trips · 1280 bags");
  });
});

describe("allocations per shift", () => {
  it("a shift works to its own allocation, else the whole day's, else the latest earlier shift's", () => {
    expect(effectiveSlot([], "2nd")).toBe("day");
    expect(effectiveSlot(["1st"], "1st")).toBe("1st");
    expect(effectiveSlot(["1st"], "3rd")).toBe("1st");
    expect(effectiveSlot(["1st", "2nd"], "3rd")).toBe("2nd");
    expect(effectiveSlot(["day", "1st"], "2nd")).toBe("day");
    expect(effectiveSlot(["2nd"], "1st")).toBe("day");
  });
  it("labels", () => {
    expect(slotLabel("day")).toBe("Whole day");
    expect(slotLabel("2nd")).toBe("2nd shift");
  });
});

describe("whole-day shift report (bases without shifts)", () => {
  it("Mombasa has 1st / 2nd / 3rd, other bases one report for the whole day", () => {
    expect(shiftsFor(true)).toEqual(["1st", "2nd", "3rd"]);
    expect(shiftsFor(false)).toEqual(["Day"]);
    expect(shiftName("Day")).toBe("Whole day");
    expect(shiftName("2nd")).toBe("2nd shift");
    expect(effectiveSlot(["1st"], "Day")).toBe("day");
    expect(isOvernight("Day")).toBe(false);
  });
  it("orders shifts across days", () => {
    expect(shiftKey("2026-12-09", "3rd")).toBeLessThan(shiftKey("2026-12-10", "1st"));
    expect(shiftKey("2026-12-10", "Day")).toBe(shiftKey("2026-12-10", "1st"));
  });
});

describe("0 trips needs a reason", () => {
  it("0 trips with bags asks for a reason; bags with trips left to the database do not", () => {
    expect(isNilLine({ ...emptyTripLine("bags"), trips: "0", tripsTyped: true, units: "640" })).toBe(true);
    expect(isNilLine({ ...emptyTripLine("bags"), units: "640" })).toBe(false);
    expect(isNilLine({ ...emptyTripLine(null), trips: "0" })).toBe(true);
    expect(isNilLine({ ...emptyTripLine(null), trips: "1" })).toBe(false);
    expect(isNilLine({ ...emptyTripLine(null), trips: "0", on_road: true })).toBe(false);
  });
});
