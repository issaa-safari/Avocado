import { describe, expect, it } from "vitest";
import { ethosClient, matchEthos, type MLine, type MNote, type MTrip } from "./ethos-matching";

const trucks = [
  { id: "t1", plate: "KDA001A", base_id: "mombasa", wialon_unit_id: "1" },
  { id: "t2", plate: "KDA002A", base_id: "nairobi", wialon_unit_id: null },
];
let n = 0;
const line = (p: Partial<MLine>): MLine => ({
  id: `l${++n}`, truck_id: "t1", date: "2026-12-10", job_id: "j1", base_id: "mombasa", slot: "day", job_file: null, cancelled: false,
  job_type: "Packages Shunting", shunting: true, client: "Apex Steel", from: "Port", to: "Apex Steel Yard", from_geo: null, to_geo: 7, ...p,
});
const note = (p: Partial<MNote>): MNote => ({
  name: `DN-${++n}`, docstatus: 1, status: "To Bill", so_name: "SO-1", plate: "KDA001A", truck_id: "t1", customer_name: "Apex Steel Ltd",
  consignee: null, posting_date: "2026-12-10", slips: [], is_return: false, per_billed: 0, ...p,
});
const run = (lines: MLine[], notes: MNote[], extra: { trips?: MTrip[]; visits?: never[] } = {}) =>
  matchEthos({ from: "2026-12-08", to: "2026-12-17", now: new Date("2026-12-17T12:00:00Z"), trucks, lines, notes, trips: extra.trips ?? [], slips: [], visits: extra.visits ?? [] });

describe("Ethos matching (preview rules)", () => {
  it("same truck + same job file on several days in a row: sure, on the note's own date (old rule sent it to check)", () => {
    const m = run([line({ date: "2026-12-09", job_file: "SO-1" }), line({ date: "2026-12-10", job_file: "SO-1" })], [note({})]);
    expect(m.notes[0]).toMatchObject({ level: "sure", oldLevel: "check", line: { date: "2026-12-10" } });
  });

  it("no line on the note's date: the latest earlier line within 2 days; none within 2 days: no allocation", () => {
    expect(run([line({ date: "2026-12-08", job_file: "SO-1" })], [note({})]).notes[0]).toMatchObject({ level: "sure", line: { date: "2026-12-08" } });
    expect(run([line({ date: "2026-12-07", job_file: "SO-1" })], [note({})]).notes[0].level).toBe("no allocation");
  });

  it("several shift lines of the same job that day are one truck-day", () => {
    const m = run([line({ job_file: "SO-1", slot: "day" }), line({ job_file: "SO-1", slot: "night" })], [note({})]);
    expect(m.notes[0]).toMatchObject({ level: "sure", line: { shifts: "day night" } });
    expect(m.units.filter((u) => u.date === "2026-12-10")).toHaveLength(1);
  });

  it("check only when the job file choice would change the client", () => {
    const m = run([line({ job_file: "SO-1" }), line({ job_file: "SO-1", job_id: "j2", client: "Other Client" })], [note({})]);
    expect(m.notes[0].level).toBe("check");
  });

  it("blank job file: one line is suggested; a different job file is check", () => {
    expect(run([line({})], [note({})]).notes[0]).toMatchObject({ level: "suggested", reason: expect.stringContaining("client agrees") });
    expect(run([line({ job_file: "SO-9" })], [note({})]).notes[0]).toMatchObject({ level: "check", reason: expect.stringContaining("different job file") });
  });

  it("cancelled jobs are not matched; a cancelled note that matches goes to check; a cancelled trip with an active note is check", () => {
    expect(run([line({ job_file: "SO-1", cancelled: true })], [note({})]).notes[0].level).toBe("no allocation");
    expect(run([line({ job_file: "SO-1" })], [note({ docstatus: 2 })]).notes[0].level).toBe("check");
    const dn = note({ name: "DN-A" });
    const trip: MTrip = { name: "DT-1", docstatus: 2, status: "Cancelled", so_name: "SO-1", dn_name: "DN-A", plate: "KDA001A", truck_id: "t1", departure_time: "2026-12-10T06:00:00Z", slips: [] };
    expect(run([line({ job_file: "SO-1" })], [dn], { trips: [trip] }).trips[0].level).toBe("check");
  });

  it("GPS is support only; a truck with no GPS unit shows 'GPS not checked'", () => {
    const m = run([line({ truck_id: "t2", base_id: "nairobi", job_file: "SO-1" })], [note({ truck_id: "t2", plate: "KDA002A" })]);
    expect(m.notes[0]).toMatchObject({ level: "sure", gps: "GPS not checked" });
    expect(run([line({ job_file: "SO-1" })], [note({})]).notes[0]).toMatchObject({ level: "sure", gps: "no visit to the job's site" });
  });

  it("Standby and Yard / Workshop are left out; shunting counts separately and allows many notes a day", () => {
    const m = run([line({ job_type: "Standby", shunting: false, job_id: "j9" }), line({ job_file: "SO-1" })], [note({}), note({})]);
    expect(m.units.map((u) => u.level).sort()).toEqual(["left out", "sure"]);
    expect(m.notes.map((x) => x.level)).toEqual(["sure", "sure"]);
    expect(m.units.find((u) => u.level === "sure")).toMatchObject({ shunting: true, notes: [expect.any(String), expect.any(String)] });
  });

  it("client is the consignee, else the customer unless it is Autoports", () => {
    expect(ethosClient({ consignee: "Maisha", customer_name: "Autoports Msa" })).toBe("Maisha");
    expect(ethosClient({ consignee: " ", customer_name: "Autoports Msa KES AC" })).toBe("");
    expect(ethosClient({ consignee: null, customer_name: "Apex" })).toBe("Apex");
  });
});
