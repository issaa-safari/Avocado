import { beforeAll, describe, expect, it } from "vitest";
import { as, asFails, createUser, day, pool } from "./helpers";

// Phase 4: who may create a report row (the PDF itself is stored by the server).

let admin: string, manager: string, clerk: string, disp: string;
let today: string, yesterday: string, lastWeek: string;

const insert = `insert into public.reports (kind, date, shift, base_id, pdf_path) values ($1, $2, $3, $4, 'x.pdf') returning id, created_by`;

beforeAll(async () => {
  admin = await createUser("admin", null, "Rep Admin");
  manager = await createUser("manager", null, "Rep Manager");
  clerk = await createUser("clerk", "mombasa", "Rep Clerk");
  disp = await createUser("dispatcher", "nairobi", "Rep Disp");
  today = await day(0);
  yesterday = await day(-1);
  lastWeek = await day(-7);
});

describe("making reports", () => {
  it("staff make reports for their own base, today and yesterday", async () => {
    const r = await as(clerk, (c) => c.query(insert, ["shift", yesterday, "Night", "mombasa"]));
    expect(r.rows[0].created_by).toBe(clerk);
    expect((await as(disp, (c) => c.query(insert, ["allocation", today, null, "nairobi"]))).rowCount).toBe(1);
  });

  it("staff can't make reports for another base or for last week", async () => {
    expect(await asFails(clerk, insert, ["allocation", today, null, "nairobi"])).toMatch(/row-level security/);
    expect(await asFails(clerk, insert, ["allocation", lastWeek, null, "mombasa"])).toMatch(/row-level security/);
  });

  it("managers and admins make reports for any base and date", async () => {
    expect((await as(manager, (c) => c.query(insert, ["allocation", lastWeek, null, "naivasha"]))).rowCount).toBe(1);
    expect((await as(admin, (c) => c.query(insert, ["shift", lastWeek, "Day", "mombasa"]))).rowCount).toBe(1);
  });

  it("logged-out users can't read or make reports", async () => {
    expect(await asFails(null, insert, ["allocation", today, null, "mombasa"])).toMatch(/permission denied/);
    expect(await asFails(null, `select * from public.reports`)).toMatch(/permission denied/);
  });

  it("staff only see recent reports; only admins change or delete them", async () => {
    await pool.query(`insert into public.reports (kind, date, base_id, pdf_path) values ('allocation', $1, 'mombasa', 'old.pdf')`, [lastWeek]);
    const seen = await as(clerk, async (c) => (await c.query(`select date::text d from public.reports where pdf_path = 'old.pdf'`)).rowCount);
    expect(seen).toBe(0);
    const del = await as(manager, async (c) => (await c.query(`delete from public.reports`)).rowCount);
    expect(del).toBe(0);
  });

  it("shared links work for 7 days", async () => {
    const { rows } = await pool.query(
      `select app.report_link_valid(now() - interval '6 days 23 hours') a, app.report_link_valid(now() - interval '7 days 1 hour') b`,
    );
    expect(rows[0]).toEqual({ a: true, b: false });
  });
});
