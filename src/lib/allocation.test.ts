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

describe("buildPayload: Stage 2 details", () => {
  it("sends the job's details without screen-only fields; lines lose crew hints and the usual tick", () => {
    const job: JobDraft = {
      ...emptyJob("s1"),
      client_id: "c1",
      details: {
        client_unknown: false,
        instruction_by: "  ",
        site_ids: [7, 35],
        job_file: "SAL-ORD-2026-00259",
        job_file_state: null,
        file_info: { name: "SAL-ORD-2026-00259", payer: "ABDI", consignee: null, owner_ids: ["c1"], owner_names: "SUMCOR", bl_number: null, containers: null, description: null, job_location: null, created: null, used_days: 0 },
      },
    };
    job.trucks = [{ key: "l1", truck_id: "t1", trailer_id: "r1", driver_id: "d1", remarks: "", crew: { driver: true, trip: "MAT-DT-1", day: "2026-12-17" }, save_usual: true }];
    const p = buildPayload("2026-12-19", "mombasa", [job], []);
    expect(p.jobs[0].details).toEqual({ client_unknown: false, instruction_by: "", site_ids: [7, 35], job_file: "SAL-ORD-2026-00259", job_file_state: null });
    expect(p.jobs[0].trucks[0]).toEqual({ truck_id: "t1", trailer_id: "r1", driver_id: "d1", remarks: "" });
  });

  it("a job of mixed Job Files leaves job_file out, so the trucks keep their own", () => {
    const job: JobDraft = { ...emptyJob(null), details: { client_unknown: false, instruction_by: "", site_ids: [] } };
    const sent = JSON.parse(JSON.stringify(buildPayload("2026-12-19", "mombasa", [job], [])));
    expect("job_file" in sent.jobs[0].details).toBe(false);
    expect("job_file_state" in sent.jobs[0].details).toBe(false);
  });
});
