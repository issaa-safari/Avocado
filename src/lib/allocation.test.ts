import { describe, expect, it } from "vitest";
import { buildPayload, emptyJob, type JobDraft } from "./allocation";

describe("buildPayload", () => {
  it("drops new jobs that were removed, sends removed saved jobs without trucks, strips UI keys", () => {
    const saved: JobDraft = { ...emptyJob("st"), id: "job-1", removed: true };
    const discarded: JobDraft = { ...emptyJob("st"), removed: true };
    const fresh: JobDraft = { ...emptyJob("st"), job_type_id: "jt" };
    fresh.trucks[0] = { ...fresh.trucks[0], truck_id: "t1", remarks: "x" };
    const p = buildPayload("2026-12-06", "mombasa", [saved, discarded, fresh], ["t9"]);
    expect(p.confirm_moves).toEqual(["t9"]);
    expect(p.jobs).toHaveLength(2);
    expect(p.jobs[0]).toMatchObject({ id: "job-1", removed: true, trucks: [] });
    expect(p.jobs[1].trucks).toEqual([{ truck_id: "t1", trailer_id: null, driver_id: null, remarks: "x" }]);
    expect(JSON.stringify(p)).not.toContain('"key"');
  });
});
