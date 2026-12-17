import { describe, expect, it } from "vitest";
import type { JobDraft } from "./allocation";
import { changesNeedingReason, countText, reasonProblems, updateText } from "./allocation-changes";

const m = {
  trucks: [
    { id: "t1", label: "KDX566S", base_id: null, usual_driver_id: null, usual_trailer_id: null },
    { id: "t2", label: "KDX572R", base_id: null, usual_driver_id: null, usual_trailer_id: null },
    { id: "t3", label: "KDA300F", base_id: null, usual_driver_id: null, usual_trailer_id: null },
  ],
  drivers: [
    { id: "d1", label: "Peter Otieno", first_name_only: false },
    { id: "d2", label: "John Kamau", first_name_only: false },
  ],
  trailers: [{ id: "r1", label: "ZJ3202" }],
  clients: [{ id: "c1", label: "APEX STEEL" }],
  jobTypes: [{ id: "jt", label: "Transport / Delivery" }],
  statuses: [{ id: "cx", label: "Cancelled" }],
};

const job = (id: string | undefined, trucks: JobDraft["trucks"], extra: Partial<JobDraft> = {}): JobDraft => ({
  key: id ?? "new",
  id,
  job_type_id: "jt",
  status_id: "al",
  client_id: "c1",
  vessel: "",
  cargo_type_id: null,
  from_place_id: null,
  to_place_id: null,
  note: "",
  trucks,
  ...extra,
});
const line = (id: string | undefined, truck: string, driver: string | null = null, trailer: string | null = null) => ({
  key: id ?? truck,
  id,
  truck_id: truck,
  driver_id: driver,
  trailer_id: trailer,
  remarks: "",
});

const saved = [job("j1", [line("a1", "t1", "d1", "r1"), line("a2", "t2")])];

describe("which changes need a reason", () => {
  it("nothing changed, or only additions: none", () => {
    expect(changesNeedingReason(saved, saved, m, "cx")).toEqual([]);
    const added = [job("j1", [...saved[0].trucks, line(undefined, "t3")]), job(undefined, [line(undefined, "t3")])];
    expect(changesNeedingReason(saved, added, m, "cx")).toEqual([]);
  });
  it("a truck replaced, taken off, a driver changed", () => {
    const edited = [job("j1", [line("a1", "t3", "d2", "r1")])];
    expect(changesNeedingReason(saved, edited, m, "cx")).toEqual([
      { key: "a1", text: "KDX566S replaced by KDA300F", suggested: "breakdown" },
      { key: "a2", text: "KDX572R taken off the APEX STEEL job" },
    ]);
    const driver = [job("j1", [line("a1", "t1", "d2", null), line("a2", "t2", "d1")])];
    expect(changesNeedingReason(saved, driver, m, "cx")).toEqual([
      { key: "a1", text: "KDX566S: driver Peter Otieno → John Kamau, trailer ZJ3202 → none", suggested: "driver_absent" },
    ]); // a2: driver filled in where there was none, no reason
  });
  it("a job removed or set to Cancelled", () => {
    expect(changesNeedingReason(saved, [{ ...saved[0], removed: true }], m, "cx")).toEqual([{ key: "job:j1", text: "Cancel the APEX STEEL job" }]);
    expect(changesNeedingReason(saved, [{ ...saved[0], status_id: "cx" }], m, "cx")).toHaveLength(1);
  });
  it("a truck moved to another job on this list needs none", () => {
    const moved = [job("j1", [line("a1", "t1", "d1", "r1")]), job(undefined, [line(undefined, "t2")])];
    expect(changesNeedingReason(saved, moved, m, "cx")).toEqual([]);
  });
});

it("checks the reasons typed", () => {
  const c = [{ key: "a", text: "" }, { key: "b", text: "" }, { key: "c", text: "" }];
  expect(reasonProblems(c, { a: { reason: "breakdown", note: "" }, b: { reason: "other", note: " " } })).toEqual({
    b: "Type the reason.",
    c: "Choose a reason.",
  });
});

it("writes the WhatsApp update with only the changes", () => {
  const text = updateText({
    base: "Mombasa",
    dayLabel: "Sun 06/12/2026",
    jobs: [
      { id: "j1", title: "APEX STEEL" },
      { id: "j2", title: "MSC" },
    ],
    changes: [
      { id: "1", job_id: "j2", kind: "truck_replaced", detail: "KDX566S replaced by KDX572R", reason: "breakdown", note: "gearbox", by_name: "M", created_at: "" },
      { id: "2", job_id: "j2", kind: "status_changed", detail: "Status: Allocated → Loading", reason: null, note: null, by_name: "M", created_at: "" },
    ],
  });
  expect(text).toBe(
    "*UPDATE – MOMBASA ALLOCATION*\nSun 06/12/2026\n\n*2. MSC*\n• KDX566S replaced by KDX572R (Breakdown – gearbox)\n• Status: Allocated → Loading",
  );
  const moved = updateText({
    base: "Mombasa",
    dayLabel: "d",
    jobs: [{ id: "j", title: "MSC" }],
    changes: [{ id: "3", job_id: "j", kind: "truck_moved", detail: "KDX563S moved to another job", reason: "moved", note: null, by_name: null, created_at: "" }],
  });
  expect(moved).toBe("*UPDATE – MOMBASA ALLOCATION*\nd\n\n*1. MSC*\n• KDX563S moved to another job");
  expect(countText(1, "job")).toBe("1 job");
  expect(countText(3, "truck")).toBe("3 trucks");
});
