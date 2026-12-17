import { beforeAll, describe, expect, it } from "vitest";
import { as, asFails, createUser, pool } from "./helpers";

// ethos_retry: sales orders Ethos would not give us. Read only with job_control; written only by the sync (service role).
let jc: string, admin: string, dispatcher: string, manager: string;

beforeAll(async () => {
  const { rows } = await pool.query(`insert into auth.users (email) values ($1) returning id`, [`jcr.${Math.random().toString(36).slice(2, 8)}@test.local`]);
  jc = rows[0].id;
  await pool.query(`insert into public.profiles (id, full_name, role, permissions, all_bases) values ($1, 'JC Retry', null, '{job_control}', true)`, [jc]);
  admin = await createUser("admin", null, "Admin R");
  dispatcher = await createUser("dispatcher", "mombasa", "Dispatcher R");
  manager = await createUser("manager", null, "Manager R");
  await pool.query(`insert into public.ethos_retry (name, state, failed_runs, last_error) values
    ('SAL-ORD-2026-90001', 'retry', 3, 'Ethos answered 500'), ('SAL-ORD-2026-90002', 'not_found', 1, 'Ethos answered 404')`);
});

describe("ethos_retry", () => {
  it("job_control users can read it", async () => {
    const n = await as(jc, async (c) => (await c.query(`select count(*)::int n from public.ethos_retry where name like 'SAL-ORD-2026-9000%'`)).rows[0].n);
    expect(n).toBe(2);
  });

  it("admins, managers and dispatchers without job_control see nothing", async () => {
    for (const u of [admin, manager, dispatcher]) {
      const n = await as(u, async (c) => (await c.query(`select count(*)::int n from public.ethos_retry`)).rows[0].n);
      expect(n).toBe(0);
    }
  });

  it("no signed-in user can write to it", async () => {
    expect(await asFails(jc, `insert into public.ethos_retry (name) values ('X')`)).toMatch(/permission denied/);
    expect(await asFails(jc, `delete from public.ethos_retry`)).toMatch(/permission denied/);
  });

  it("only allows the two states", async () => {
    await expect(pool.query(`insert into public.ethos_retry (name, state) values ('Y', 'gone')`)).rejects.toThrow(/check/);
  });

  it("is not in the audit log", async () => {
    const { rows } = await pool.query(
      `select count(*)::int n from pg_trigger where tgrelid = 'public.ethos_retry'::regclass and not tgisinternal`);
    expect(rows[0].n).toBe(0);
  });
});
