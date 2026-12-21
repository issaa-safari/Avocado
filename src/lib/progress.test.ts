import { describe, expect, it } from "vitest";
import { finishedText, fromNairobiLocal, hoursText, nairobiLocalNow, nextStep, siteTimeText, sourceText, stepTimes, toProgress, whenText, type StepRow } from "./progress";
import { progressLine } from "./reports";

describe("truck progress helpers", () => {
  it("steps run Allocated → … → Back in Yard, with nothing after", () => {
    expect(nextStep("allocated")?.label).toBe("Loading");
    expect(nextStep("on_way_back")?.label).toBe("Back in Yard");
    expect(nextStep("back_in_yard")).toBeUndefined();
  });

  it("hours read simply", () => {
    expect([hoursText(0.4), hoursText(2), hoursText(2.5), hoursText(null)]).toEqual(["24 min", "2 h", "2.5 h", "—"]);
  });

  it("time at the client: queue and inside apart (GPS), or from staff taps", () => {
    expect(siteTimeText({ queue_hours: 2, inside_hours: 5, site_time_source: "gps" })).toBe("Queue 2 h · Inside 5 h (GPS)");
    expect(siteTimeText({ queue_hours: null, inside_hours: 0.5, site_time_source: "gps" })).toBe("Inside 30 min (GPS)");
    expect(siteTimeText({ queue_hours: null, inside_hours: 3, site_time_source: "staff" })).toBe("At the client 3 h (from staff)");
    expect(siteTimeText({ queue_hours: null, inside_hours: null, site_time_source: null })).toBeNull();
  });

  it("times over midnight show the date; same-day times show only the time (Nairobi)", () => {
    expect(whenText("2026-12-20T20:48:00Z", "2026-12-20")).toBe("23:48");
    expect(whenText("2026-12-20T23:30:00Z", "2026-12-20")).toBe("21/12 02:30");
  });

  it("datetime-local values are Nairobi time", () => {
    expect(fromNairobiLocal("2026-12-21T14:05")).toBe("2026-12-21T11:05:00.000Z");
    expect(nairobiLocalNow(new Date("2026-12-21T21:30:00Z"))).toBe("2026-12-22T00:30");
  });

  it("the latest step row counts; GPS rows say so", () => {
    const rows: StepRow[] = [
      { kind: "step", step: "arrived", at: "2026-12-21T08:00:00Z", source: "gps", by: null, site: "MAVUNO GATE", note: null, reason: null },
      { kind: "step", step: "offloaded", at: "2026-12-21T11:00:00Z", source: "gps", by: null, site: "MAVUNO GATE", note: "GPS: left the client", reason: null },
    ];
    const t = stepTimes(rows);
    expect(sourceText(t.arrived!)).toBe("GPS · MAVUNO GATE");
    expect(sourceText(t.offloaded!)).toBe("GPS: left the client");
    expect(sourceText({ source: "staff", by: "Caleb", site: null, note: null, kind: "step" })).toBe("Caleb");
  });

  it("finished lines say how", () => {
    expect(finishedText({ finished_at: "2026-12-21T15:00:00Z", finished_how: "yard", moved_to: null, line_date: "2026-12-21" })).toBe("Back in yard 18:00");
    expect(finishedText({ finished_at: "2026-12-22T05:00:00Z", finished_how: "moved", moved_to: "2026-12-22", line_date: "2026-12-21" })).toBe("Moved to the 22/12 allocation");
    expect(finishedText({ finished_at: null, finished_how: null, moved_to: null, line_date: "2026-12-21" })).toBeNull();
  });

  it("rows from the database: numbers and dates normalised", () => {
    const [p] = toProgress([{ line_id: "x", line_date: "2026-12-20", queue_hours: "2.0", inside_hours: null, hints: null, steps: null, moved_to: null }]);
    expect([p.queue_hours, p.inside_hours, p.hints, p.steps, p.line_date]).toEqual([2, null, [], [], "2026-12-20"]);
  });

  it("report line for WhatsApp", () => {
    expect(progressLine({ plate: "KDX563R", client: "KTDA", step: "Arrived", atClient: "Queue 2 h · Inside 5 h (GPS)", from: "2026-12-20" }))
      .toBe("• KDX563R – KTDA · Arrived · Queue 2 h · Inside 5 h (GPS) · from 20/12");
  });
});
