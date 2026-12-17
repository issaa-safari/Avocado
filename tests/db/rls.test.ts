import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addJob, addTruck, as, asFails, createUser, day, idOf, pool } from "./helpers";

let admin: string, manager: string, mbsDispatcher: string, nbiDispatcher: string;
let mbsClerk: string, inactive: string, noProfile: string;
let d: { lastWeek: string; dayBefore: string; yesterday: string; today: string; tomorrow: string };
let jobs: Record<string, string>;
let truck: string;

beforeAll(async () => {
  admin = await createUser("admin", null, "Issa Admin");
  manager = await createUser("manager", null, "Ops Manager");
  mbsDispatcher = await createUser("dispatcher", "mombasa", "Majohn Dispatcher");
  nbiDispatcher = await createUser("dispatcher", "nairobi", "Caleb Dispatcher");
  mbsClerk = await createUser("clerk", "mombasa", "Wyclife Clerk");
  inactive = await createUser("dispatcher", "mombasa", "Former Staff", { active: false });
  noProfile = await createUser("clerk", null, "No Profile", { withProfile: false });

  d = {
    lastWeek: await day(-7),
    dayBefore: await day(-2),
    yesterday: await day(-1),
    today: await day(0),
    tomorrow: await day(1),
  };
  jobs = {};
  for (const [k, date] of Object.entries(d)) jobs[k] = await addJob(date, "mombasa");
  jobs.nbiToday = await addJob(d.today, "nairobi");

  truck = await addTruck("KDX566S");
  // one truck row per job, on different trucks so rule 1 doesn't interfere
  let i = 0;
  for (const [k, jobId] of Object.entries(jobs)) {
    const t = k === "today" ? truck : await addTruck(`KDA${100 + i++}A`);
    await pool.query(`insert into public.allocation_trucks (job_id, truck_id) values ($1, $2)`, [jobId, t]);
  }
  // shift reports + a trip line for last week and today
  for (const date of [d.lastWeek, d.today]) {
    const { rows } = await pool.query(
      `insert into public.shift_reports (date, shift, base_id) values ($1, 'Day', 'mombasa')
         on conflict (date, shift, base_id) do update set shift = excluded.shift returning id`,
      [date],
    );
    await pool.query(`insert into public.trip_lines (shift_report_id, truck_id, trips) values ($1, $2, 3)`, [
      rows[0].id,
      truck,
    ]);
  }
});

afterAll(async () => {
  await pool.end();
});

async function visibleJobDates(user: string | null): Promise<string[]> {
  return as(user, async (c) => {
    const { rows } = await c.query(
      `select distinct date::text as d from public.allocation_jobs where base_id = 'mombasa' order by 1`,
    );
    return rows.map((r) => r.d);
  });
}

describe("staff can only see today and yesterday", () => {
  it("a dispatcher cannot read last week's allocations", async () => {
    const dates = await visibleJobDates(mbsDispatcher);
    expect(dates).toEqual([d.yesterday, d.today, d.tomorrow]);
    expect(dates).not.toContain(d.lastWeek);
    expect(dates).not.toContain(d.dayBefore);
  });

  it("a dispatcher cannot read last week's allocation trucks, even by id", async () => {
    const rows = await as(mbsDispatcher, async (c) =>
      (await c.query(`select * from public.allocation_trucks where job_id = $1`, [jobs.lastWeek])).rows,
    );
    expect(rows).toHaveLength(0);
  });

  it("a clerk cannot read last week's shift reports or trip lines", async () => {
    const res = await as(mbsClerk, async (c) => ({
      reports: (await c.query(`select date::text as d from public.shift_reports where base_id = 'mombasa'`)).rows.map((r) => r.d),
      lines: (await c.query(`select date::text as d from public.trip_lines where base_id = 'mombasa'`)).rows.map((r) => r.d),
    }));
    expect(res.reports).toEqual([d.today]);
    expect(res.lines).toEqual([d.today]);
  });

  it("staff see other bases' work for today (shared fleet) but not their history", async () => {
    const rows = await as(mbsDispatcher, async (c) =>
      (await c.query(`select base_id, date::text as d from public.allocation_jobs where base_id = 'nairobi'`)).rows,
    );
    expect(rows).toEqual([{ base_id: "nairobi", d: d.today }]);
  });

  it("staff cannot change a visible job's date back to last week", async () => {
    const msg = await asFails(mbsDispatcher, `update public.allocation_jobs set date = $1 where id = $2`, [
      d.lastWeek,
      jobs.today,
    ]);
    expect(msg).toMatch(/row-level security/);
  });

  it("staff cannot update or delete last week's rows (they are invisible)", async () => {
    const n = await as(mbsDispatcher, async (c) => {
      const u = await c.query(`update public.allocation_jobs set note = 'x' where id = $1`, [jobs.lastWeek]);
      const del = await c.query(`delete from public.allocation_jobs where id = $1`, [jobs.lastWeek]);
      return (u.rowCount ?? 0) + (del.rowCount ?? 0);
    });
    expect(n).toBe(0);
  });
});

describe("admin and manager see all history", () => {
  it("manager reads last week", async () => {
    expect(await visibleJobDates(manager)).toEqual([d.lastWeek, d.dayBefore, d.yesterday, d.today, d.tomorrow]);
  });
  it("admin reads last week", async () => {
    expect(await visibleJobDates(admin)).toContain(d.lastWeek);
  });
  it("manager cannot write allocations", async () => {
    const msg = await asFails(manager, `insert into public.allocation_jobs (date, base_id) values ($1, 'mombasa')`, [
      d.today,
    ]);
    expect(msg).toMatch(/row-level security/);
  });
});

describe("no access without an active profile", () => {
  it("logged-out (anon) users get permission denied", async () => {
    const msg = await asFails(null, `select * from public.allocation_jobs`);
    expect(msg).toMatch(/permission denied/);
  });
  it("a deactivated user sees nothing", async () => {
    expect(await visibleJobDates(inactive)).toEqual([]);
    const trucks = await as(inactive, async (c) => (await c.query(`select * from public.trucks`)).rows);
    expect(trucks).toHaveLength(0);
  });
  it("a login without a profile sees nothing", async () => {
    expect(await visibleJobDates(noProfile)).toEqual([]);
  });
});

describe("who can write what", () => {
  it("dispatcher can allocate for own base today", async () => {
    await as(mbsDispatcher, async (c) => {
      const { rows } = await c.query(
        `insert into public.allocation_jobs (date, base_id) values ($1, 'mombasa') returning created_by`,
        [d.today],
      );
      expect(rows[0].created_by).toBe(mbsDispatcher);
    });
  });
  it("dispatcher cannot allocate for another base", async () => {
    const msg = await asFails(mbsDispatcher, `insert into public.allocation_jobs (date, base_id) values ($1, 'nairobi')`, [
      d.today,
    ]);
    expect(msg).toMatch(/row-level security/);
  });
  it("dispatcher cannot add a truck to another base's job", async () => {
    const t = await addTruck("KDB200B");
    const msg = await asFails(
      mbsDispatcher,
      `insert into public.allocation_trucks (job_id, truck_id) values ($1, $2)`,
      [jobs.nbiToday, t],
    );
    expect(msg).toMatch(/row-level security/);
  });
  it("another base's dispatcher cannot edit Mombasa's job (but can see it)", async () => {
    const res = await as(nbiDispatcher, async (c) => ({
      seen: (await c.query(`select 1 from public.allocation_jobs where id = $1`, [jobs.today])).rowCount,
      updated: (await c.query(`update public.allocation_jobs set note = 'x' where id = $1`, [jobs.today])).rowCount,
    }));
    expect(res).toEqual({ seen: 1, updated: 0 });
  });
  it("dispatcher cannot back-date an allocation to last week", async () => {
    const msg = await asFails(mbsDispatcher, `insert into public.allocation_jobs (date, base_id) values ($1, 'mombasa')`, [
      d.lastWeek,
    ]);
    expect(msg).toMatch(/row-level security/);
  });
  it("clerk cannot enter allocations", async () => {
    const msg = await asFails(mbsClerk, `insert into public.allocation_jobs (date, base_id) values ($1, 'mombasa')`, [
      d.today,
    ]);
    expect(msg).toMatch(/row-level security/);
  });
  it("clerk can enter yesterday's night shift report for own base", async () => {
    await as(mbsClerk, async (c) => {
      await c.query(`insert into public.shift_reports (date, shift, base_id) values ($1, 'Night', 'mombasa')`, [
        d.yesterday,
      ]);
    });
  });
  it("clerk cannot enter a shift report for another base", async () => {
    const msg = await asFails(mbsClerk, `insert into public.shift_reports (date, shift, base_id) values ($1, 'Day', 'naivasha')`, [
      d.today,
    ]);
    expect(msg).toMatch(/row-level security/);
  });
  it("staff cannot spoof created_by", async () => {
    await as(mbsDispatcher, async (c) => {
      const { rows } = await c.query(
        `insert into public.allocation_jobs (date, base_id, created_by) values ($1, 'mombasa', $2) returning created_by`,
        [d.today, admin],
      );
      expect(rows[0].created_by).toBe(mbsDispatcher);
    });
  });
});

describe("profiles and audit log", () => {
  it("staff cannot promote themselves", async () => {
    const n = await as(mbsClerk, async (c) => {
      const r = await c.query(`update public.profiles set role = 'admin' where id = $1`, [mbsClerk]);
      return r.rowCount;
    });
    expect(n).toBe(0);
    const { rows } = await pool.query(`select role from public.profiles where id = $1`, [mbsClerk]);
    expect(rows[0].role).toBe("clerk");
  });
  it("staff read only their own profile", async () => {
    const rows = await as(mbsClerk, async (c) => (await c.query(`select id from public.profiles`)).rows);
    expect(rows).toEqual([{ id: mbsClerk }]);
  });
  it("staff cannot read the audit log; manager can", async () => {
    expect(await as(mbsDispatcher, async (c) => (await c.query(`select 1 from public.audit_log`)).rowCount)).toBe(0);
    expect(await as(manager, async (c) => (await c.query(`select 1 from public.audit_log`)).rowCount)).toBeGreaterThan(0);
  });
  it("nobody can write the audit log directly", async () => {
    const msg = await asFails(admin, `insert into public.audit_log (table_name, action) values ('x', 'INSERT')`);
    expect(msg).toMatch(/permission denied/);
  });
  it("records who changed what, with old and new values", async () => {
    await as(mbsDispatcher, async (c) => {
      await c.query(`update public.allocation_jobs set note = 'loading at berth 11' where id = $1`, [jobs.today]);
      const { rows } = await c.query(
        `select user_id, action, old_data->>'note' as old_note, new_data->>'note' as new_note
           from public.audit_log where table_name = 'allocation_jobs' and row_id = $1 order by id desc limit 1`,
        [jobs.today],
      );
      // audit log is not readable by the dispatcher, so check as owner within the same transaction
      expect(rows).toHaveLength(0);
      await c.query(`reset role`);
      const owner = await c.query(
        `select user_id, action, old_data->>'note' as old_note, new_data->>'note' as new_note
           from public.audit_log where table_name = 'allocation_jobs' and row_id = $1 order by id desc limit 1`,
        [jobs.today],
      );
      expect(owner.rows[0]).toEqual({
        user_id: mbsDispatcher,
        action: "UPDATE",
        old_note: null,
        new_note: "loading at berth 11",
      });
    });
  });
});

describe("master data", () => {
  it("staff-added values are flagged for admin review", async () => {
    await as(mbsDispatcher, async (c) => {
      const { rows } = await c.query(
        `insert into public.clients (name, added_by_staff) values ('NEW CLIENT LTD', false) returning added_by_staff`,
      );
      expect(rows[0].added_by_staff).toBe(true);
    });
  });
  it("admin-added values are not flagged", async () => {
    await as(admin, async (c) => {
      const { rows } = await c.query(`insert into public.clients (name) values ('ADMIN CLIENT') returning added_by_staff`);
      expect(rows[0].added_by_staff).toBe(false);
    });
  });
  it("staff cannot add statuses or job types, or edit trucks", async () => {
    expect(await asFails(mbsDispatcher, `insert into public.statuses (name) values ('Flying')`)).toMatch(/row-level security/);
    expect(await asFails(mbsClerk, `insert into public.job_types (name) values ('Other')`)).toMatch(/row-level security/);
    const n = await as(mbsDispatcher, async (c) => (await c.query(`update public.trucks set active = false`)).rowCount);
    expect(n).toBe(0);
  });
  it("client names are unique ignoring case and spaces", async () => {
    const msg = await asFails(admin, `insert into public.clients (name) values ('  msc ')`);
    expect(msg).toMatch(/duplicate key/);
  });
  it("drivers saved with a first name only are flagged", async () => {
    const { rows } = await pool.query(
      `insert into public.drivers (full_name) values ('Charles'), ('Charles Lejo') returning first_name_only`,
    );
    expect(rows.map((r) => r.first_name_only)).toEqual([true, false]);
  });
});

describe("database-level business rules", () => {
  it("plates are normalised: 'kdx 972 r' -> KDX972R", async () => {
    const { rows } = await pool.query(`insert into public.trucks (plate) values ('kdx 972 r') returning plate`);
    expect(rows[0].plate).toBe("KDX972R");
  });
  it("one active allocation per truck per day, across bases (rules 1 & 2)", async () => {
    // truck is already active on jobs.today (Mombasa); Nairobi can't also take it
    const msg = await asFails(
      admin,
      `insert into public.allocation_trucks (job_id, truck_id) values ($1, $2)`,
      [jobs.nbiToday, truck],
    );
    expect(msg).toMatch(/Already allocated at another base that day/);
  });
  it("a replaced row doesn't block the new allocation", async () => {
    await as(admin, async (c) => {
      const { rows } = await c.query(
        `update public.allocation_trucks set status = 'replaced', replaced_at = now()
          where truck_id = $1 and date = $2 and status = 'active' returning id`,
        [truck, d.today],
      );
      expect(rows).toHaveLength(1);
      await c.query(`insert into public.allocation_trucks (job_id, truck_id) values ($1, $2)`, [jobs.nbiToday, truck]);
    });
  });
  it("a driver can't be on two trucks on the same day (rule 3)", async () => {
    const { rows } = await pool.query(`insert into public.drivers (full_name) values ('Peter Otieno') returning id`);
    const [t1, t2] = [await addTruck("KDC301C"), await addTruck("KDC302C")];
    const msg = await asFails(
      admin,
      `insert into public.allocation_trucks (job_id, truck_id, driver_id) values ($1, $2, $4), ($1, $3, $4)`,
      [jobs.today, t1, t2, rows[0].id],
    );
    expect(msg).toMatch(/allocation_trucks_one_active_driver_per_slot/);
  });
  it("a trailer can't be on two trucks on the same day (rule 3)", async () => {
    const { rows } = await pool.query(`insert into public.trailers (plate) values ('zj 3202') returning id, plate`);
    expect(rows[0].plate).toBe("ZJ3202");
    const [t1, t2] = [await addTruck("KDC401C"), await addTruck("KDC402C")];
    const msg = await asFails(
      admin,
      `insert into public.allocation_trucks (job_id, truck_id, trailer_id) values ($1, $2, $4), ($1, $3, $4)`,
      [jobs.today, t1, t2, rows[0].id],
    );
    expect(msg).toMatch(/allocation_trucks_one_active_trailer_per_slot/);
  });
  it("DN / gate pass numbers are unique forever, ignoring spaces and case (rule 4)", async () => {
    // last week's line used 7276; a clerk today (who can't even see it) must still be refused
    await pool.query(`update public.trip_lines set dn_or_gate_pass = '7276' where date = $1 and base_id = 'mombasa'`, [d.lastWeek]);
    const { rows } = await pool.query(`select id from public.shift_reports where date = $1 and base_id = 'mombasa' and shift = 'Day'`, [d.today]);
    const msg = await asFails(
      mbsClerk,
      `insert into public.trip_lines (shift_report_id, truck_id, trips, dn_or_gate_pass) values ($1, $2, 1, ' 72 76 ')`,
      [rows[0].id, truck],
    );
    expect(msg).toMatch(/trip_lines_dn_unique/);
  });
  it("child rows take date and base from their parent", async () => {
    const { rows } = await pool.query(
      `select date::text as d, base_id from public.allocation_trucks where job_id = $1`,
      [jobs.nbiToday],
    );
    expect(rows[0]).toEqual({ d: d.today, base_id: "nairobi" });
  });
  it("seed data loaded", async () => {
    expect(await idOf("job_types", "Container Shunting")).toBeTruthy();
    expect(await idOf("statuses", "Replaced")).toBeTruthy();
    const { rows } = await pool.query(`select count(*)::int as n from public.places`);
    expect(rows[0].n).toBe(15);
  });
});
