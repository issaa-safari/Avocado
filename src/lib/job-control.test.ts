import { describe, expect, it } from "vitest";
import { JOB_CONTROL } from "./job-control-settings";
import {
  detectJobs,
  departures,
  groupUnbilled,
  isUnbilled,
  jobControl,
  kmKey,
  quantities,
  slipNumbers,
  type JcInput,
  type JcLine,
  type JcNote,
  type JcOrder,
  type JcVisit,
  COUNTED_SECTIONS,
} from "./job-control";

// Nairobi local time helper: t("10", "08:00") = 10/12/2026 08:00 EAT
const t = (day: string, hm: string) => new Date(`2026-12-${day}T${hm}:00+03:00`).toISOString();
const d = (day: string) => `2026-12-${day}`;

const YARD = { id: 1, name: "AUTOPORTS YARD - Mombasa" };
const YARD2 = { id: 2, name: "YARD - Nairobi" };
const CFS = { id: 34, name: "AUTOPORTS CFS" };
const PORT = { id: 10, name: "PORT - Kilindini" };
const CUST = { id: 20, name: "CUSTOMER - Bamburi" };
const NAIROBI = { id: 99, name: "Nairobi" };
const WEIGH = { id: 50, name: "WEIGHBRIDGE - Mlolongo" };
const geofences = [
  { wialon_id: 1, name: YARD.name, type: "yard" },
  { wialon_id: 2, name: YARD2.name, type: "yard" },
  { wialon_id: 34, name: CFS.name, type: "yard" },
  { wialon_id: 10, name: PORT.name, type: "loading" },
  { wialon_id: 20, name: CUST.name, type: "customer" },
  { wialon_id: 99, name: NAIROBI.name, type: "customer" },
  { wialon_id: 50, name: WEIGH.name, type: "other" },
];

const TRUCK = "t1";
const visit = (g: { id: number; name: string }, type: string, from: string, to: string | null): JcVisit => ({
  truck_id: TRUCK,
  geofence_id: g.id,
  name: g.name,
  type,
  arrived_at: from,
  left_at: to ?? from,
  ongoing: to == null,
});
const line = (date: string, over: Partial<JcLine> = {}): JcLine => ({
  id: `l-${date}-${over.job_id ?? "j1"}`,
  job_id: "j1",
  truck_id: TRUCK,
  date,
  slot: null,
  job_file: "SAL-ORD-2026-00255",
  client_id: "c1",
  client: "Bamburi",
  to_place_id: "p1",
  to_place: "Bamburi",
  from_geofence_ids: [],
  base_id: "MSA",
  ...over,
});
const note = (over: Partial<JcNote> = {}): JcNote => ({
  name: "MAT-DN-2026-08000",
  truck_id: TRUCK,
  plate: "KDK114Z",
  so_name: "SAL-ORD-2026-00255",
  posting_date: d("10"),
  status: "To Bill",
  docstatus: 1,
  is_return: false,
  per_billed: 0,
  slips: ["4451"],
  customer_name: "Bamburi Cement",
  ...over,
});
const order = (over: Partial<JcOrder> = {}): JcOrder => ({
  name: "SAL-ORD-2026-00255",
  status: "To Deliver and Bill",
  docstatus: 1,
  customer_name: "Bamburi Cement",
  consignee: "Bamburi",
  bl_number: "MSC123",
  job_location: "Mombasa",
  created_at: t("01", "09:00"),
  items: [],
  ...over,
});

function input(over: Partial<JcInput> = {}): JcInput {
  return {
    now: new Date(t("10", "12:00")),
    trucks: [{ id: TRUCK, plate: "KDK114Z", base_id: "MSA", gps: true }],
    geofences,
    visits: [],
    stops: [],
    lines: [],
    kmReached: new Map(),
    notes: [],
    unbilled: [],
    orders: [],
    daily: [],
    tripLines: [],
    waiting: [],
    ...over,
  };
}
const jobsOf = (i: JcInput) => detectJobs(i);

describe("job start", () => {
  it("starts when the truck reaches a customer after leaving the yard, at any distance", () => {
    const j = jobsOf(input({ visits: [visit(YARD, "yard", t("10", "06:00"), t("10", "07:00")), visit(CUST, "customer", t("10", "07:20"), t("10", "09:00"))] }));
    expect(j).toHaveLength(1);
    expect(j[0]).toMatchObject({ start_reason: "site", started_at: t("10", "07:20"), start_place: CUST.name, customer_at: t("10", "07:20") });
  });

  it("starts at a loading site or a border", () => {
    const j = jobsOf(input({ visits: [visit(YARD, "yard", t("10", "06:00"), t("10", "07:00")), visit(PORT, "loading", t("10", "07:30"), t("10", "08:00"))] }));
    expect(j[0]).toMatchObject({ start_reason: "site", start_place: PORT.name, customer_at: null });
  });

  it("does not start while the truck is still in the yard", () => {
    expect(jobsOf(input({ visits: [visit(YARD, "yard", t("10", "06:00"), null)] }))).toEqual([]);
  });

  it("starts on a 30-minute stop outside known sites; the 'Nairobi' geofence is not a known site", () => {
    const visits = [visit(YARD, "yard", t("10", "06:00"), t("10", "07:00"))];
    const stop = (ids: number[], minutes = 35) => ({ truck_id: TRUCK, started_at: t("10", "08:00"), ended_at: t("10", "08:35"), minutes, geofence_ids: ids, place: "Mariakani" });
    expect(jobsOf(input({ visits, stops: [stop([])] }))[0]).toMatchObject({ start_reason: "stop", started_at: t("10", "08:00"), start_place: "Mariakani" });
    expect(jobsOf(input({ visits, stops: [stop([NAIROBI.id])] }))[0]?.start_reason).toBe("stop");
    expect(jobsOf(input({ visits, stops: [stop([WEIGH.id])] }))[0]?.start_reason).toBe("stop");
    expect(jobsOf(input({ visits, stops: [stop([YARD2.id])] }))).toEqual([]);
    expect(jobsOf(input({ visits, stops: [stop([], 29)] }))).toEqual([]);
  });

  it("starts when the truck has driven 50 km since leaving the yard", () => {
    const visits = [visit(YARD, "yard", t("10", "06:00"), t("10", "07:00"))];
    expect(departures(visits)).toEqual([{ truck_id: TRUCK, after: t("10", "07:00") }]);
    const km = new Map([[kmKey(TRUCK, t("10", "07:00")), t("10", "08:10")]]);
    expect(jobsOf(input({ visits, kmReached: km }))[0]).toMatchObject({ start_reason: "km", started_at: t("10", "08:10") });
  });

  it("takes the earliest of the three rules", () => {
    const visits = [visit(YARD, "yard", t("10", "06:00"), t("10", "07:00")), visit(CUST, "customer", t("10", "11:00"), t("10", "12:00"))];
    const km = new Map([[kmKey(TRUCK, t("10", "07:00")), t("10", "08:10")]]);
    expect(jobsOf(input({ visits, kmReached: km }))[0]).toMatchObject({ start_reason: "km", customer_at: t("10", "11:00") });
  });

  it("a yard-to-yard move under 50 km with no stop is not a job", () => {
    const visits = [visit(YARD, "yard", t("10", "06:00"), t("10", "07:00")), visit(CFS, "yard", t("10", "07:20"), null)];
    expect(jobsOf(input({ visits }))).toEqual([]);
  });

  it("Autoport CFS is the loading site for jobs that start there", () => {
    const visits = [visit(YARD, "yard", t("10", "06:00"), t("10", "07:00")), visit(CFS, "yard", t("10", "07:20"), t("10", "09:00"))];
    const lines = [line(d("10"), { from_geofence_ids: [CFS.id] })];
    expect(jobsOf(input({ visits, lines }))[0]).toMatchObject({ start_reason: "site", start_place: CFS.name, started_at: t("10", "07:20") });
  });
});

describe("job end", () => {
  const out = visit(YARD, "yard", t("10", "06:00"), t("10", "07:00"));

  it("ends when the truck stops in a yard after reaching its customer", () => {
    const j = jobsOf(input({ now: new Date(t("11", "12:00")), visits: [out, visit(CUST, "customer", t("10", "08:00"), t("10", "10:00")), visit(YARD2, "yard", t("10", "12:00"), null)] }));
    expect(j[0]).toMatchObject({ end_reason: "yard_after_customer", ended_at: t("10", "12:00") });
  });

  it("ends when the truck returns to the yard it started from", () => {
    const km = new Map([[kmKey(TRUCK, t("10", "07:00")), t("10", "08:00")]]);
    const j = jobsOf(input({ visits: [out, visit(YARD, "yard", t("10", "11:00"), null)], kmReached: km }));
    expect(j[0]).toMatchObject({ end_reason: "origin_yard", ended_at: t("10", "11:00") });
  });

  it("a stop in another yard on the way does not end it", () => {
    const km = new Map([[kmKey(TRUCK, t("10", "07:00")), t("10", "08:00")]]);
    const visits = [out, visit(YARD2, "yard", t("10", "15:00"), t("10", "18:00")), visit(CUST, "customer", t("11", "08:00"), t("11", "10:00"))];
    const j = jobsOf(input({ now: new Date(t("11", "12:00")), visits, kmReached: km, lines: [line(d("10"))] }));
    expect(j).toHaveLength(1);
    expect(j[0]).toMatchObject({ ended_at: null, customer_at: t("11", "08:00") });
  });

  it("a delivery note existing does not end a job", () => {
    const visits = [out, visit(CUST, "customer", t("10", "08:00"), t("10", "10:00"))];
    const i = input({ visits, lines: [line(d("10"))], notes: [note()], now: new Date(t("10", "20:00")) });
    expect(jobControl(i).jobs[0]).toMatchObject({ ended_at: null });
  });

  it("ends when the truck is allocated to a new job, and the new job then starts", () => {
    const km = new Map([[kmKey(TRUCK, t("10", "07:00")), t("10", "08:00")]]);
    const visits = [out, visit(CUST, "customer", t("11", "09:00"), t("11", "10:00"))];
    const lines = [line(d("10")), line(d("11"), { job_id: "j2", job_file: "SAL-ORD-2026-00260", client_id: "c2", to_place_id: "p2" })];
    const j = jobsOf(input({ now: new Date(t("11", "12:00")), visits, lines, kmReached: km }));
    expect(j).toHaveLength(2);
    expect(j[0]).toMatchObject({ end_reason: "new_allocation", ended_at: t("11", "00:00") });
    expect(j[1]).toMatchObject({ started_at: t("11", "09:00"), ended_at: null });
    expect(j[1].lines[0].job_file).toBe("SAL-ORD-2026-00260");
  });

  it("the same job allocated again the next day is the same job", () => {
    const km = new Map([[kmKey(TRUCK, t("10", "07:00")), t("10", "08:00")]]);
    const lines = [line(d("10")), line(d("11"), { job_id: "j9" })];
    const j = jobsOf(input({ now: new Date(t("11", "12:00")), visits: [out], lines, kmReached: km }));
    expect(j).toHaveLength(1);
    expect(j[0].lines.map((l) => l.date)).toEqual([d("10"), d("11")]);
  });
});

describe("flags", () => {
  const out = visit(YARD, "yard", t("10", "06:00"), t("10", "07:00"));
  const atCust = visit(CUST, "customer", t("10", "08:00"), t("10", "10:00"));

  it("unauthorised: a job with no allocation", () => {
    const r = jobControl(input({ visits: [out, atCust], lines: [line(d("09"), { truck_id: "other" })] }));
    expect(r.unauthorised).toHaveLength(1);
    expect(r.unauthorised[0].plate).toBe("KDK114Z");
  });

  it("unauthorised only counts from the day the truck's base started entering allocations", () => {
    expect(jobControl(input({ visits: [out, atCust] })).unauthorised).toEqual([]); // base never used the app
    expect(jobControl(input({ visits: [out, atCust], lines: [line(d("11"), { truck_id: "other" })] })).unauthorised).toEqual([]);
    expect(jobControl(input({ visits: [out, atCust], lines: [line(d("10"), { truck_id: "other", base_id: "NBI" })] })).unauthorised).toEqual([]);
  });

  it("test allocations don't count as the day a base started", () => {
    const visits = [visit(YARD, "yard", t("06", "06:00"), t("06", "07:00")), visit(CUST, "customer", t("06", "08:00"), t("06", "10:00"))];
    const i = input({ now: new Date(t("06", "12:00")), visits, lines: [line(d("06"), { truck_id: "other", base_id: "MSA" })] });
    const settings = { ...JOB_CONTROL, testAllocations: [{ base: "MSA", date: d("06") }] };
    expect(jobControl(i).unauthorised).toHaveLength(1);
    expect(jobControl(i, settings).unauthorised).toEqual([]);
  });

  it("a truck that left on an allocated day and reached the customer a day later is on that allocation", () => {
    const visits = [visit(YARD, "yard", t("08", "06:00"), t("08", "18:10")), visit(CUST, "customer", t("09", "06:03"), t("09", "09:00"))];
    const r = jobControl(input({ now: new Date(t("09", "12:00")), visits, lines: [line(d("08"))] }));
    expect(r.unauthorised).toEqual([]);
    expect(r.jobs[0].lines[0].date).toBe(d("08"));
  });

  it("a job started before 06:00 belongs to the previous day's allocation", () => {
    const visits = [visit(YARD, "yard", t("10", "20:00"), t("11", "03:00")), visit(CUST, "customer", t("11", "04:00"), t("11", "05:00"))];
    const r = jobControl(input({ now: new Date(t("11", "12:00")), visits, lines: [line(d("10"))] }));
    expect(r.unauthorised).toEqual([]);
    expect(r.jobs[0].lines[0].date).toBe(d("10"));
  });

  it("multi-day transit: a truck still out on an earlier allocation is not unauthorised", () => {
    const km = new Map([[kmKey(TRUCK, t("10", "07:00")), t("10", "09:00")]]);
    const visits = [
      out,
      visit(YARD2, "yard", t("10", "20:00"), t("11", "06:00")), // overnight in another yard on the way
      visit(CUST, "customer", t("12", "10:00"), t("12", "14:00")), // reaches the customer on day 3
    ];
    const daily = [{ truck_id: TRUCK, date: d("11"), km: 0.4 }];
    const r = jobControl(input({ now: new Date(t("12", "20:00")), visits, kmReached: km, lines: [line(d("10"))], notes: [note()], daily }));
    expect(r.jobs).toHaveLength(1);
    expect(r.unauthorised).toEqual([]);
    expect(r.truckNotUsed).toEqual([]); // parked in a yard on day 2 but still out on the job
  });

  it("no job file: amber when the job starts, red at 18:00", () => {
    const i = input({ visits: [out, atCust], lines: [line(d("10"), { job_file: null })] });
    const amber = jobControl({ ...i, now: new Date(t("10", "17:59")) }).noJobFile;
    expect(amber).toHaveLength(1);
    expect(amber[0]).toMatchObject({ level: "amber", red_at: t("10", "18:00") });
    expect(jobControl({ ...i, now: new Date(t("10", "18:00")) }).noJobFile[0].level).toBe("red");
  });

  it("no job file: a job started after 18:00 turns red at 09:00 the next day", () => {
    const visits = [visit(YARD, "yard", t("10", "06:00"), t("10", "19:00")), visit(CUST, "customer", t("10", "19:30"), t("10", "21:00"))];
    const i = input({ visits, lines: [line(d("10"), { job_file: null })] });
    expect(jobControl({ ...i, now: new Date(t("11", "08:59")) }).noJobFile[0]).toMatchObject({ level: "amber", red_at: t("11", "09:00") });
    expect(jobControl({ ...i, now: new Date(t("11", "09:00")) }).noJobFile[0].level).toBe("red");
  });

  it("no job file: none before the job starts, none when a Job File is set", () => {
    expect(jobControl(input({ visits: [visit(YARD, "yard", t("10", "06:00"), null)], lines: [line(d("10"), { job_file: null })] })).noJobFile).toEqual([]);
    expect(jobControl(input({ visits: [out, atCust], lines: [line(d("10"))] })).noJobFile).toEqual([]);
  });

  it("no job file: the truck's delivery note (same day or the day before) supplies the file", () => {
    const lines = [line(d("10"), { job_file: null })];
    const r = jobControl(input({ visits: [out, atCust], lines, notes: [note({ posting_date: d("09") })] }));
    expect(r.noJobFile).toEqual([]);
    expect(r.jobs[0].file_from_note).toBe("SAL-ORD-2026-00255");
    expect(jobControl(input({ visits: [out, atCust], lines, notes: [note({ posting_date: d("08") })] })).noJobFile).toHaveLength(1);
  });

  it("wrong job file: the truck's note that day is on another Sales Order", () => {
    const r = jobControl(input({ lines: [line(d("10"))], notes: [note({ so_name: "SAL-ORD-2026-00193" })] }));
    expect(r.wrongJobFile).toHaveLength(1);
    expect(r.wrongJobFile[0].notes[0].so_name).toBe("SAL-ORD-2026-00193");
    expect(jobControl(input({ lines: [line(d("10"))], notes: [note()] })).wrongJobFile).toEqual([]);
  });

  it("no delivery note: customer reached, no note by the end of the next day", () => {
    const i = input({ visits: [out, atCust], lines: [line(d("10"))] });
    expect(jobControl({ ...i, now: new Date(t("11", "23:59")) }).noDeliveryNote).toEqual([]);
    const late = jobControl({ ...i, now: new Date(t("12", "00:01")) }).noDeliveryNote;
    expect(late).toHaveLength(1);
    expect(late[0]).toMatchObject({ customer: CUST.name, due: t("12", "00:00") });
    expect(jobControl({ ...i, now: new Date(t("12", "08:00")), notes: [note({ posting_date: d("11") })] }).noDeliveryNote).toEqual([]);
  });

  it("job file, no truck: an active file with no truck for 24 hours", () => {
    const orders = [order({ name: "SAL-ORD-2026-00255", created_at: t("01", "09:00") })];
    const now = new Date(t("10", "12:00"));
    expect(jobControl(input({ now, orders, lines: [line(d("08"))] })).fileNoTruck).toHaveLength(1);
    expect(jobControl(input({ now, orders, lines: [line(d("09"))] })).fileNoTruck).toEqual([]); // until 24:00 on 9/12 = 12 h ago
    expect(jobControl(input({ now, orders: [order({ created_at: t("10", "01:00") })] })).fileNoTruck).toEqual([]);
  });

  it("job files: open and recent are active; older open files go to 'Old jobs to close'", () => {
    const orders = [
      order({ name: "SAL-ORD-2026-00001", created_at: "2026-10-01T09:00:00+03:00" }),
      order({ name: "SAL-ORD-2026-00002", created_at: "2026-10-01T09:00:00+03:00" }),
      order({ name: "SAL-ORD-2026-00003", status: "Completed" }),
      order({ name: "SAL-ORD-2026-00004" }),
    ];
    const r = jobControl(input({ orders, notes: [note({ so_name: "SAL-ORD-2026-00002", posting_date: d("05") })] }));
    expect(r.activeFiles.map((f) => f.name).sort()).toEqual(["SAL-ORD-2026-00002", "SAL-ORD-2026-00004"]);
    expect(r.oldFiles.map((f) => f.name)).toEqual(["SAL-ORD-2026-00001"]);
  });

  it("client delay: longer at the site than the client's free hours", () => {
    const w = (over: number) => ({ id: `w${over}`, plate: "KDK114Z", site: CUST.name, client: "Bamburi", arrived_at: t("10", "08:00"), hours: 3 + over, free_hours: 3, over, ongoing: false });
    expect(jobControl(input({ waiting: [w(0), w(1.5)] })).clientDelay.map((x) => x.over)).toEqual([1.5]);
  });

  it("truck not used: no allocation and parked all day", () => {
    const now = new Date(t("11", "12:00"));
    const daily = [{ truck_id: TRUCK, date: d("10"), km: 0.5 }];
    expect(jobControl(input({ now, daily })).truckNotUsed).toEqual([{ truck_id: TRUCK, plate: "KDK114Z", base_id: "MSA", date: d("10"), km: 0.5 }]);
    expect(jobControl(input({ now, daily, lines: [line(d("10"))] })).truckNotUsed).toEqual([]);
    expect(jobControl(input({ now, daily: [{ truck_id: TRUCK, date: d("10"), km: 30 }] })).truckNotUsed).toEqual([]);
    // today only counts from 18:00
    expect(jobControl(input({ now: new Date(t("11", "18:30")), daily: [{ truck_id: TRUCK, date: d("11"), km: 0 }] })).truckNotUsed.map((x) => x.date)).toEqual([d("11")]);
  });

  it("trucks without GPS are listed separately and never flagged as not used", () => {
    const trucks = [{ id: TRUCK, plate: "KDK114Z", base_id: "MSA", gps: false }];
    const r = jobControl(input({ trucks, lines: [line(d("10"))], daily: [{ truck_id: TRUCK, date: d("09"), km: 0 }] }));
    expect(r.noGps).toEqual([{ truck_id: TRUCK, plate: "KDK114Z", base_id: "MSA", job_file: "SAL-ORD-2026-00255" }]);
    expect(r.truckNotUsed).toEqual([]);
    expect(r.unauthorised).toEqual([]);
  });

  it("delivered, not invoiced: after 3 days, by Job File from 1/12; older ones listed separately", () => {
    const today = d("10");
    expect(isUnbilled(note({ posting_date: d("07") }), today)).toBe(true);
    expect(isUnbilled(note({ posting_date: d("08") }), today)).toBe(false); // only 2 days
    expect(isUnbilled(note({ posting_date: d("07"), per_billed: 100 }), today)).toBe(false);
    expect(isUnbilled(note({ posting_date: d("07"), is_return: true }), today)).toBe(false);
    expect(isUnbilled(note({ posting_date: d("07"), status: "Cancelled", docstatus: 2 }), today)).toBe(false);
    const unbilled = [
      note({ name: "A", posting_date: d("02") }),
      note({ name: "B", posting_date: d("05"), per_billed: 50 }),
      note({ name: "C", posting_date: d("05"), so_name: "SAL-ORD-2026-00193" }),
      note({ name: "D", posting_date: "2026-11-20", so_name: "SAL-ORD-2026-00131" }),
    ];
    const r = jobControl(input({ unbilled }));
    expect(r.unbilled).toEqual([
      { so_name: "SAL-ORD-2026-00255", customer: "Bamburi Cement", notes: 2, oldest: d("02"), newest: d("05"), examples: ["A", "B"] },
      { so_name: "SAL-ORD-2026-00193", customer: "Bamburi Cement", notes: 1, oldest: d("05"), newest: d("05"), examples: ["C"] },
    ]);
    expect(r.unbilledOld.map((g) => g.so_name)).toEqual(["SAL-ORD-2026-00131"]);
    expect(groupUnbilled([])).toEqual([]);
  });

  it("slip not in Ethos: matched without leading zeros or trailing marks", () => {
    expect(slipNumbers("04317")).toEqual(["4317"]);
    expect(slipNumbers("4317_ / 04318-")).toEqual(["4317", "4318"]);
    expect(slipNumbers("GP")).toEqual([]);
    const tripLines = [
      { id: "a", truck_id: TRUCK, plate: "KDK114Z", date: d("08"), shift: "Day", dn: "04451" },
      { id: "b", truck_id: TRUCK, plate: "KDK114Z", date: d("08"), shift: "Day", dn: "04317" },
      { id: "c", truck_id: TRUCK, plate: "KDK114Z", date: d("09"), shift: "Day", dn: "04999" }, // not due yet
    ];
    const r = jobControl(input({ tripLines, notes: [note()] }));
    expect(r.slipNotInEthos.map((x) => x.id)).toEqual(["b"]);
  });

  it("the home count adds up the flags", () => {
    const r = jobControl(input({ visits: [out, atCust], lines: [line(d("09"), { truck_id: "other" })] }));
    expect(r.count).toBe(1);
  });

  it("Home and the page add up the same 9 sections", () => {
    const r = jobControl(input({ visits: [out, atCust], lines: [line(d("09"), { truck_id: "other" })] }));
    expect(COUNTED_SECTIONS).toHaveLength(9);
    expect(new Set(COUNTED_SECTIONS.map((x) => x.key)).size).toBe(9);
    expect(COUNTED_SECTIONS.reduce((n, x) => n + r[x.key].length, 0)).toBe(r.count);
  });
});

describe("quantities", () => {
  it("shows delivered and remaining only when the units match", () => {
    expect(quantities([{ qty: 10, uom: "Unit", delivered_qty: 4 }, { qty: 5, uom: "unit ", delivered_qty: 5 }])).toEqual({ uom: "Unit", qty: 15, delivered: 9, remaining: 6 });
    expect(quantities([{ qty: 10, uom: "Unit", delivered_qty: 4 }, { qty: 5, uom: "Ton", delivered_qty: 5 }])).toBeNull();
    expect(quantities([])).toBeNull();
  });
});
