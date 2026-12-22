import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { as, asFails, createUser, pool } from "./helpers";

// Faster Home: the "to check" badge reads a saved count (job control only, newest wins, not in the audit log).
let jc: string, dispatcher: string, finance: string;

async function userWith(perms: string[], name: string) {
  const { rows } = await pool.query(`insert into auth.users (email) values ($1) returning id`, [`${name.replace(/\W+/g, ".")}.${Math.random().toString(36).slice(2, 8)}@test.local`]);
  await pool.query(`insert into public.profiles (id, full_name, role, permissions, all_bases) values ($1, $2, null, $3, true)`, [rows[0].id, name, perms]);
  return rows[0].id as string;
}
const save = (n: number, at: string) =>
  `select public.job_control_snapshot_save(${n}, '{"unauthorised": ${n}}'::jsonb, '${at}'::timestamptz)`;

beforeAll(async () => {
  jc = await userWith(["job_control"], "JC Snapshot");
  finance = await userWith(["reports", "dashboard", "history"], "Finance Snapshot");
  dispatcher = await createUser("dispatcher", "mombasa", "Dispatcher Snapshot");
});
afterAll(async () => {
  await pool.query(`delete from public.job_control_snapshot`);
});

describe("saved Job control count", () => {
  it("job control saves and reads it; a newer count replaces an older one, never the other way", async () => {
    const r = await as(jc, async (c) => {
      await c.query(save(40, "2026-12-22T10:00:00Z"));
      await c.query(save(42, "2026-12-22T10:15:00Z"));
      await c.query(save(39, "2026-12-22T10:05:00Z")); // late, older calculation: ignored
      return (await c.query(`select to_check, sections, computed_at, computed_by from public.job_control_snapshot`)).rows;
    });
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ to_check: 42, sections: { unauthorised: 42 }, computed_by: jc });
    expect(new Date(r[0].computed_at).toISOString()).toBe("2026-12-22T10:15:00.000Z");
  });
  it("dispatchers, Finance-type users and the public can neither read nor save it", async () => {
    await pool.query(`insert into public.job_control_snapshot (id, to_check) values (1, 7) on conflict (id) do update set to_check = 7`);
    for (const u of [dispatcher, finance]) {
      expect(await as(u, async (c) => (await c.query(`select * from public.job_control_snapshot`)).rows)).toHaveLength(0);
      expect(await asFails(u, save(1, "2026-12-22T10:00:00Z"))).toMatch(/Only job control/);
    }
    expect(await asFails(jc, `update public.job_control_snapshot set to_check = 0`)).toMatch(/permission denied/);
    expect(await asFails(null, `select * from public.job_control_snapshot`)).toMatch(/permission denied/);
  });
  it("rejects a bad count or a time in the future, and is not in the audit log", async () => {
    expect(await asFails(jc, save(-1, "2026-12-22T10:00:00Z"))).toMatch(/Bad job control count/);
    expect(await asFails(jc, save(1, "2099-01-01T00:00:00Z"))).toMatch(/Bad job control count/);
    const trg = await pool.query(`select tgname from pg_trigger where tgrelid = 'public.job_control_snapshot'::regclass and not tgisinternal`);
    expect(trg.rows).toHaveLength(0);
  });
});
