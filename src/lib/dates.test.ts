import { describe, expect, it } from "vitest";
import { addDays, formatDate, formatDateTime, todayISO } from "./dates";

describe("dates (Africa/Nairobi, dd/mm/yyyy)", () => {
  it("today in Nairobi rolls over at 21:00 UTC", () => {
    expect(todayISO(new Date("2026-12-06T20:59:00Z"))).toBe("2026-12-06");
    expect(todayISO(new Date("2026-12-06T21:00:00Z"))).toBe("2026-12-07");
  });
  it("formats dd/mm/yyyy", () => {
    expect(formatDate("2026-11-16")).toBe("16/11/2026");
    expect(formatDateTime("2026-11-16T03:05:00Z")).toBe("16/11/2026 06:05");
  });
  it("adds days across month ends", () => {
    expect(addDays("2026-12-01", -1)).toBe("2026-11-30");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
});
