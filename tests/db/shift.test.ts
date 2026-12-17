import { beforeAll, describe, expect, it } from "vitest";
import type { PoolClient } from "pg";
import { addTruck, as, createUser, day, idOf, pool } from "./helpers";

// Shift reports (section 4, rules 4, 5, 7, 8, 9) via public.save_trip_lines.

let clerk: string, clerk2: string, disp: string, nbiClerk: string, manager: string, admin: string;
let today: string, yesterday: string, lastWeek: string;
let T: Record<string, string>;
let alloc: Record<string, string>; // truck plate -> active allocation_trucks id (today, mombasa)
let msc: string, hanann: string;

type Line = {
  id?: string;
  trips?: number | null;
  units?: number | null;
  unit_type?: string | null;
  container_no?: string;
  dn_or_gate_pass?: string;
  weight_t?: number | null;
  remarks?: string;
  nil_reason?: string;
};
type Result = {
  ok: boolean;
  line_ids?: string[];
  trips?: number;
  units?: number | null;
  on_allocation?: boolean;
  errors?: { line?: number; field?: string; code: string; message: string; can_confirm?: boolean; container?: string }[];
};

async function save(
  c: PoolClient,
  truck: string,
  lines: Line[],
  o: { date?: string; shift?: string; base?: string; confirm?: string[] } = {},
): Promise<Result> {
  const { rows } = await c.query(`select public.save_trip_lines($1) as r`, [
    JSON.stringify({
      date: o.date ?? today,
      base_id: o.base ?? "mombasa",
      shift: o.shift ?? "Day",
      truck_id: T[truck],
      lines,
      confirm_containers: o.confirm ?? [],
    }),
  ]);
  return rows[0].r;
}

/** Allocate a truck for a client (as the database owner). */
async function allocate(date: string, base: string, plate: string, client: string): Promise<string> {
  const { rows: j } = await pool.query(
    `insert into public.allocation_jobs (date, base_id, client_id) values ($1, $2, $3) returning id`,
    [date, base, client],
  );
  const { rows } = await pool.query(
    `insert into public.allocation_trucks (job_id, truck_id) values ($1, $2) returning id`,
    [j[0].id, T[plate]],
  );
  return rows[0].id;
}

/** A line saved in the past, as the database owner (Naivasha, so other test files' Mombasa counts are untouched). */
async function pastLine(date: string, plate: string, f: { dn?: string; container?: string; alloc?: string; shift?: string }) {
  const { rows } = await pool.query(
    `insert into public.shift_reports (date, shift, base_id) values ($1, $2, 'naivasha')
       on conflict (date, shift, base_id) do update set shift = excluded.shift returning id`,
    [date, f.shift ?? "Day"],
  );
  await pool.query(
    `insert into public.trip_lines (shift_report_id, truck_id, allocation_truck_id, trips, dn_or_gate_pass, container_no)
     values ($1, $2, $3, 1, $4, $5)`,
    [rows[0].id, T[plate], f.alloc ?? null, f.dn ?? null, f.container ?? null],
  );
}

const ddmm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

beforeAll(async () => {
  admin = await createUser("admin", null, "Shift Admin");
  clerk = await createUser("clerk", "mombasa", "Wyclife Shift");
  clerk2 = await createUser("clerk", "mombasa", "Anderson Shift");
  disp = await createUser("dispatcher", "mombasa", "Majohn Shift");
  nbiClerk = await createUser("clerk", "nairobi", "Florian Shift");
  manager = await createUser("manager", null, "Manager Shift");
  today = await day(0);
  yesterday = await day(-1);
  lastWeek = await day(-7);
  T = {};
  for (const p of ["KDS101A", "KDS102B", "KDS103C", "KDS104D", "KDS105E", "KDS106F"]) T[p] = await addTruck(p);
  msc = await idOf("clients", "MSC");
  hanann = await idOf("clients", "HANANN INVESTMENT COMPANY LTD");
  alloc = {};
  for (const p of ["KDS101A", "KDS102B", "KDS103C", "KDS104D"]) alloc[p] = await allocate(today, "mombasa", p, msc);
});

describe("saving a truck's trips (rule 9)", () => {
  it("links lines to the truck's allocation and creates the shift report", async () => {
    await as(clerk, async (c) => {
      const r = await save(c, "KDS101A", [{ trips: 3, unit_type: "containers" }]);
      expect(r).toMatchObject({ ok: true, trips: 3, on_allocation: true });
      const { rows } = await c.query(
        `select t.allocation_truck_id, t.date::text, t.shift, t.base_id, t.created_by from public.trip_lines t where t.id = $1`,
        [r.line_ids![0]],
      );
      expect(rows[0]).toMatchObject({ allocation_truck_id: alloc.KDS101A, date: today, shift: "Day", base_id: "mombasa", created_by: clerk });
    });
  });

  it("a truck that isn't on the allocation is saved and flagged 'not on allocation'", async () => {
    await as(clerk, async (c) => {
      const r = await save(c, "KDS105E", [{ trips: 2 }]);
      expect(r).toMatchObject({ ok: true, on_allocation: false });
      const { rows } = await c.query(`select allocation_truck_id from public.trip_lines where id = $1`, [r.line_ids![0]]);
      expect(rows[0].allocation_truck_id).toBeNull();
    });
  });

  it("0 trips = NIL is a valid report, with the reason the truck didn't work", async () => {
    await as(clerk, async (c) => {
      const no = await save(c, "KDS102B", [{ trips: 0 }]);
      expect(no.errors?.[0]).toMatchObject({ field: "nil_reason", code: "required", message: "NIL: say why the truck didn't work." });
      expect((await save(c, "KDS102B", [{ trips: 0, nil_reason: "other" }])).errors?.[0]).toMatchObject({ field: "remarks" });
      expect((await save(c, "KDS102B", [{ trips: 0, nil_reason: "lunch" }])).errors?.[0]).toMatchObject({ code: "invalid" });
      expect(await save(c, "KDS102B", [{ trips: 0, nil_reason: "breakdown", remarks: "clutch" }])).toMatchObject({ ok: true, trips: 0 });
      const { rows } = await c.query(`select nil_reason from public.trip_lines where truck_id = $1 and date = $2`, [T.KDS102B, today]);
      expect(rows[0].nil_reason).toBe("breakdown");
    });
  });

  it("a NIL reason is dropped when the line has trips", async () => {
    await as(clerk, async (c) => {
      expect(await save(c, "KDS102B", [{ trips: 2, nil_reason: "waiting" }])).toMatchObject({ ok: true, trips: 2 });
      const { rows } = await c.query(`select nil_reason from public.trip_lines where truck_id = $1 and date = $2`, [T.KDS102B, today]);
      expect(rows[0].nil_reason).toBeNull();
    });
  });

  it("0 trips with bags still needs a reason (Loading, Offloading, Waiting fuel), and keeps it", async () => {
    await as(clerk, async (c) => {
      const no = await save(c, "KDS102B", [{ trips: 0, units: 640, unit_type: "bags" }]);
      expect(no.errors?.[0]).toMatchObject({ field: "nil_reason", code: "required", message: "0 trips: say why (for example Loading or Offloading)." });
      for (const reason of ["loading", "offloading", "waiting_fuel"]) {
        expect(await save(c, "KDS102B", [{ trips: 0, units: 640, unit_type: "bags", nil_reason: reason }])).toMatchObject({ ok: true, trips: 0 });
        const { rows } = await c.query(`select nil_reason, units from public.trip_lines where truck_id = $1 and date = $2`, [T.KDS102B, today]);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ nil_reason: reason, units: "640.00" });
      }
      // bags with trips left blank work out the trips: no reason needed
      expect(await save(c, "KDS102B", [{ units: 640, unit_type: "bags" }])).toMatchObject({ ok: true });
      const { rows } = await c.query(`select trips, nil_reason from public.trip_lines where truck_id = $1 and date = $2`, [T.KDS102B, today]);
      expect(rows[0].trips).toBeGreaterThan(0);
      expect(rows[0].nil_reason).toBeNull();
    });
  });

  it("old 0-trip lines with units and no reason stay valid", async () => {
    // Lines saved before reasons were needed are not changed by the migration; the table still accepts them.
    const { rows } = await pool.query(
      `select count(*)::int n from pg_constraint where conname = 'trip_lines_nil_reason_check'
         and pg_get_constraintdef(oid) like '%waiting_fuel%'`);
    expect(rows[0].n).toBe(1);
  });

  it("trips are required", async () => {
    await as(clerk, async (c) => {
      const r = await save(c, "KDS102B", [{ dn_or_gate_pass: "1" }]);
      expect(r.errors?.[0]).toMatchObject({ code: "required", field: "trips", line: 0 });
    });
  });

  it("two clerks fill the same shift report, one truck each; re-saving edits, empty clears", async () => {
    await as(clerk, async (c) => {
      const a = await save(c, "KDS101A", [{ trips: 1 }, { trips: 2 }], { shift: "2nd" });
      expect(a).toMatchObject({ ok: true, trips: 3 });
      await c.query(`reset role`); // switch user inside one transaction
      await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: clerk2, role: "authenticated" })]);
      await c.query(`set local role authenticated`);
      const b = await save(c, "KDS102B", [{ trips: 4 }], { shift: "2nd" });
      expect(b.ok).toBe(true);
      const { rows } = await c.query(
        `select count(distinct shift_report_id)::int reports, count(*)::int lines from public.trip_lines where date = $1 and shift = '2nd' and base_id = 'mombasa'`,
        [today],
      );
      expect(rows[0]).toEqual({ reports: 1, lines: 3 });
      // edit truck 1: keep line 1 (now 5 trips), drop line 2
      const e = await save(c, "KDS101A", [{ id: a.line_ids![0], trips: 5 }], { shift: "2nd" });
      expect(e).toMatchObject({ ok: true, trips: 5, line_ids: [a.line_ids![0]] });
      const cleared = await save(c, "KDS102B", [], { shift: "2nd" });
      expect(cleared).toMatchObject({ ok: true, trips: 0, line_ids: [] });
    });
  });

  it("a line id from another truck is refused", async () => {
    await as(clerk, async (c) => {
      const a = await save(c, "KDS101A", [{ trips: 1 }], { shift: "3rd" });
      const r = await save(c, "KDS102B", [{ id: a.line_ids![0], trips: 1 }], { shift: "3rd" });
      expect(r.errors?.[0].code).toBe("row_stale");
    });
  });
});

describe("rule 4: DN / gate pass numbers are unique forever", () => {
  beforeAll(async () => {
    await pastLine(lastWeek, "KDS106F", { dn: "4276" });
  });

  it("refuses a number used weeks ago, and says where (even though staff can't see that day)", async () => {
    await as(clerk, async (c) => {
      const r = await save(c, "KDS101A", [{ trips: 1, dn_or_gate_pass: "4276" }]);
      expect(r.ok).toBe(false);
      expect(r.errors?.[0]).toMatchObject({
        code: "dn_used",
        field: "dn_or_gate_pass",
        message: `4276 was used on ${ddmm(lastWeek)} for KDS106F (Day shift).`,
      });
      // RLS still hides that day from the clerk
      const { rows } = await c.query(`select count(*)::int n from public.trip_lines where date = $1`, [lastWeek]);
      expect(rows[0].n).toBe(0);
    });
  });

  it("compares numbers ignoring spaces, dashes and case", async () => {
    await as(clerk, async (c) => {
      const r = await save(c, "KDS101A", [{ trips: 1, dn_or_gate_pass: " 42-76 " }]);
      expect(r.errors?.[0].code).toBe("dn_used");
      const ok = await save(c, "KDS103C", [{ trips: 1, dn_or_gate_pass: "gp 4323" }]);
      expect(ok.ok).toBe(true);
      const { rows } = await c.query(`select dn_or_gate_pass from public.trip_lines where id = $1`, [ok.line_ids![0]]);
      expect(rows[0].dn_or_gate_pass).toBe("GP4323");
      expect((await save(c, "KDS104D", [{ trips: 1, dn_or_gate_pass: "GP-4323" }])).errors?.[0].code).toBe("dn_used");
    });
  });

  it("refuses the same number twice on one truck", async () => {
    await as(clerk, async (c) => {
      const r = await save(c, "KDS101A", [
        { trips: 1, dn_or_gate_pass: "8001" },
        { trips: 1, dn_or_gate_pass: "8001" },
      ]);
      expect(r.errors?.[0]).toMatchObject({ code: "dn_duplicate", line: 1 });
    });
  });

  it("re-saving the truck's own lines keeps its numbers, and two lines can swap numbers", async () => {
    await as(clerk, async (c) => {
      const a = await save(c, "KDS101A", [
        { trips: 1, dn_or_gate_pass: "8101" },
        { trips: 1, dn_or_gate_pass: "8102" },
      ]);
      expect(a.ok).toBe(true);
      const [l1, l2] = a.line_ids!;
      expect((await save(c, "KDS101A", [{ id: l1, trips: 1, dn_or_gate_pass: "8101", remarks: "ok" }, { id: l2, trips: 1, dn_or_gate_pass: "8102" }])).ok).toBe(true);
      const sw = await save(c, "KDS101A", [
        { id: l1, trips: 1, dn_or_gate_pass: "8102" },
        { id: l2, trips: 1, dn_or_gate_pass: "8101" },
      ]);
      expect(sw.ok).toBe(true);
    });
  });

  it("the database refuses a duplicate even without the function", async () => {
    await as(admin, async (c) => {
      const { rows } = await c.query(
        `insert into public.shift_reports (date, shift, base_id) values ($1, 'Day', 'naivasha') returning id`,
        [today],
      );
      await expect(
        c.query(`insert into public.trip_lines (shift_report_id, truck_id, trips, dn_or_gate_pass) values ($1, $2, 1, '4276')`, [
          rows[0].id,
          T.KDS101A,
        ]),
      ).rejects.toThrow(/trip_lines_dn_unique/);
    });
  });
});

describe("rule 5: container reported again within 2 days", () => {
  beforeAll(async () => {
    // KDS103C carried MSCU1234567 for MSC yesterday (night shift)
    const y = await allocate(yesterday, "naivasha", "KDS103C", msc);
    await pastLine(yesterday, "KDS103C", { container: "MSCU1234567", alloc: y, shift: "Night" });
    // and a different container 3 days ago
    const old = await allocate(await day(-3), "naivasha", "KDS103C", msc);
    await pastLine(await day(-3), "KDS103C", { container: "MSCU7654321", alloc: old });
  });

  it("warns on the same container, truck and client, until confirmed", async () => {
    await as(clerk, async (c) => {
      const r = await save(c, "KDS103C", [{ trips: 1, unit_type: "containers", container_no: "mscu 123456-7" }]);
      expect(r.ok).toBe(false);
      expect(r.errors?.[0]).toMatchObject({
        code: "container_repeat",
        can_confirm: true,
        container: "MSCU1234567",
        message: `Container MSCU1234567 was already reported for KDS103C on ${ddmm(yesterday)} (Night shift). Count it again?`,
      });
      const ok = await save(c, "KDS103C", [{ trips: 1, unit_type: "containers", container_no: "MSCU1234567" }], {
        confirm: ["MSCU1234567"],
      });
      expect(ok.ok).toBe(true);
    });
  });

  it("no warning for another truck, another client, or more than 2 days ago", async () => {
    await as(clerk, async (c) => {
      expect((await save(c, "KDS104D", [{ trips: 1, container_no: "MSCU1234567" }])).ok).toBe(true);
      expect((await save(c, "KDS103C", [{ trips: 1, container_no: "MSCU7654321" }])).ok).toBe(true);
    });
    // KDS103C moved to HANANN today: same container but another client
    await as(admin, async (c) => {
      await c.query(`update public.allocation_jobs set client_id = $1 where id = (select job_id from public.allocation_trucks where id = $2)`, [
        hanann,
        alloc.KDS103C,
      ]);
      expect((await save(c, "KDS103C", [{ trips: 1, container_no: "MSCU1234567" }])).ok).toBe(true);
    });
  });

  it("the same container twice on one truck in one save is also a warning", async () => {
    await as(clerk, async (c) => {
      const r = await save(c, "KDS104D", [
        { trips: 1, container_no: "TGHU0000001" },
        { trips: 1, container_no: "TGHU0000001" },
      ]);
      expect(r.errors?.[0]).toMatchObject({ code: "container_repeat", line: 1 });
    });
  });
});

describe("rule 8: units", () => {
  it("containers: trips = containers", async () => {
    await as(clerk, async (c) => {
      const r = await save(c, "KDS101A", [{ trips: 1, units: 3, unit_type: "containers" }], { shift: "1st" });
      expect(r).toMatchObject({ ok: true, trips: 3, units: 3 });
      const r2 = await save(c, "KDS102B", [{ trips: 2, unit_type: "containers" }], { shift: "1st" });
      expect(r2).toMatchObject({ ok: true, trips: 2, units: 2 });
    });
  });

  it("coils: trips as entered, units = coils", async () => {
    await as(clerk, async (c) => {
      expect(await save(c, "KDS103C", [{ trips: 1, units: 4, unit_type: "coils" }], { shift: "1st" })).toMatchObject({
        ok: true,
        trips: 1,
        units: 4,
      });
    });
  });

  it("fertilizer bags: 1120 / 1280 bags = 2 loads unless trips are given", async () => {
    await as(clerk, async (c) => {
      expect(await save(c, "KDS104D", [{ units: 1280, unit_type: "bags" }], { shift: "1st" })).toMatchObject({ trips: 2, units: 1280 });
      expect(await save(c, "KDS104D", [{ units: 1120, unit_type: "bags" }], { shift: "1st" })).toMatchObject({ trips: 2 });
      expect(await save(c, "KDS104D", [{ trips: 3, units: 1280, unit_type: "bags" }], { shift: "1st" })).toMatchObject({ trips: 3 });
      const r = await save(c, "KDS104D", [{ trips: 2, unit_type: "bags" }], { shift: "1st" });
      expect(r.errors?.[0]).toMatchObject({ code: "required", field: "units" });
    });
  });

  it("loads_for_bags", async () => {
    const { rows } = await pool.query(
      `select array_agg(app.loads_for_bags(b) order by o) r from unnest(array[0, 560, 640, 1120, 1280, 1680, 1920]) with ordinality u(b, o)`,
    );
    expect(rows[0].r).toEqual([0, 1, 1, 2, 2, 3, 3]);
  });

  it("refuses nonsense numbers", async () => {
    await as(clerk, async (c) => {
      const r = await save(c, "KDS101A", [{ trips: -1 }, { trips: 1.5 }, { trips: 1, weight_t: 900 }], { shift: "1st" });
      expect(r.errors?.map((e) => [e.line, e.field])).toEqual([
        [0, "trips"],
        [1, "trips"],
        [2, "weight_t"],
      ]);
    });
  });
});

describe("rule 7: night shift date", () => {
  it("the night shift of a day starts at 12:00 Nairobi time", async () => {
    const { rows } = await pool.query(
      `select app.night_shift_started('2026-12-06', '2026-12-06 07:00+03') a,
              app.night_shift_started('2026-12-06', '2026-12-06 19:00+03') b,
              app.night_shift_started('2026-12-06', '2026-12-07 07:30+03') c,
              app.night_shift_started('2026-12-06', '2026-12-06 08:59Z') d`,
    );
    expect(rows[0]).toEqual({ a: false, b: true, c: true, d: false }); // 08:59Z = 11:59 Nairobi
  });

  it("last night's report posted this morning is saved under yesterday", async () => {
    await as(clerk, async (c) => {
      expect((await save(c, "KDS105E", [{ trips: 2 }], { date: yesterday, shift: "Night" })).ok).toBe(true);
    });
  });

  it("a Night report dated today is refused before 12:00", async () => {
    const { rows } = await pool.query(`select app.night_shift_started(app.today(), now()) started`);
    await as(clerk, async (c) => {
      const r = await save(c, "KDS105E", [{ trips: 2 }], { shift: "Night" });
      if (rows[0].started) expect(r.ok).toBe(true);
      else
        expect(r.errors?.[0]).toMatchObject({
          code: "night_shift_date",
          message: expect.stringContaining(`belongs to ${ddmm(yesterday)}/`),
        });
    });
  });

  it("the 3rd shift (23:00-05:30) follows the same rule; 1st and 2nd don't", async () => {
    const { rows } = await pool.query(`select app.night_shift_started(app.today(), now()) started`);
    await as(clerk, async (c) => {
      expect((await save(c, "KDS106F", [{ trips: 1 }], { date: yesterday, shift: "3rd" })).ok).toBe(true);
      const r = await save(c, "KDS106F", [{ trips: 1 }], { shift: "3rd" });
      if (rows[0].started) expect(r.ok).toBe(true);
      else
        expect(r.errors?.[0]).toMatchObject({
          code: "night_shift_date",
          message: `Tonight's 3rd shift hasn't started yet. A 3rd shift report posted in the morning belongs to ${ddmm(yesterday)}/${yesterday.slice(0, 4)}.`,
        });
      expect((await save(c, "KDS106F", [{ trips: 1 }], { shift: "1st" })).ok).toBe(true);
      expect((await save(c, "KDS106F", [{ trips: 1 }], { shift: "2nd" })).ok).toBe(true);
    });
  });

  it("future shifts are refused", async () => {
    await as(clerk, async (c) => {
      expect((await save(c, "KDS101A", [{ trips: 1 }], { date: await day(1) })).errors?.[0].code).toBe("future");
    });
  });
});

describe("who can save", () => {
  it("dispatchers and clerks of the base, and admins; not other bases, managers or old days", async () => {
    expect(await as(disp, (c) => save(c, "KDS101A", [{ trips: 1 }], { shift: "Day" }))).toMatchObject({ ok: true });
    expect(await as(admin, (c) => save(c, "KDS101A", [{ trips: 1 }], { date: lastWeek }))).toMatchObject({ ok: true });
    expect((await as(nbiClerk, (c) => save(c, "KDS101A", [{ trips: 1 }]))).errors?.[0].code).toBe("forbidden");
    expect((await as(manager, (c) => save(c, "KDS101A", [{ trips: 1 }]))).errors?.[0].code).toBe("forbidden");
    expect((await as(clerk, (c) => save(c, "KDS101A", [{ trips: 1 }], { date: lastWeek }))).errors?.[0].code).toBe("forbidden");
    await expect(as(null, (c) => save(c, "KDS101A", [{ trips: 1 }]))).rejects.toThrow(/permission denied/);
  });

  it("every saved line is in the audit log with the clerk's id", async () => {
    await as(clerk, async (c) => {
      const r = await save(c, "KDS101A", [{ trips: 2, dn_or_gate_pass: "9901" }], { shift: "Day" });
      await c.query(`reset role`);
      const { rows } = await c.query(
        `select action, user_id, new_data ->> 'dn_or_gate_pass' dn from public.audit_log where table_name = 'trip_lines' and row_id = $1`,
        [r.line_ids![0]],
      );
      expect(rows).toEqual([{ action: "INSERT", user_id: clerk, dn: "9901" }]);
    });
  });
});
