import { Pool, type PoolClient } from "pg";
import { testDbUrl } from "./setup";

export const pool = new Pool({ connectionString: testDbUrl(), max: 4 });

export type Role = "admin" | "manager" | "dispatcher" | "clerk";

/** Create an auth user + profile directly (as the database owner, like the service role does). */
export async function createUser(
  role: Role,
  base: string | null,
  name: string,
  opts: { active?: boolean; withProfile?: boolean } = {},
): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into auth.users (email) values ($1) returning id`,
    [`${name.toLowerCase().replace(/\W+/g, ".")}.${Math.random().toString(36).slice(2, 8)}@test.local`],
  );
  const id = rows[0].id;
  if (opts.withProfile !== false) {
    await pool.query(
      `insert into public.profiles (id, full_name, role, base_id, active) values ($1, $2, $3, $4, $5)`,
      [id, name, role, base, opts.active ?? true],
    );
  }
  return id;
}

/**
 * Run fn as a logged-in user exactly as PostgREST does: role `authenticated`
 * and the JWT claims in request.jwt.claims. Always rolled back.
 * Pass null for the logged-out (anon) role.
 */
export async function as<T>(userId: string | null, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query(`set local role ${userId ? "authenticated" : "anon"}`);
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [
      JSON.stringify(userId ? { sub: userId, role: "authenticated" } : { role: "anon" }),
    ]);
    return await fn(c);
  } finally {
    await c.query("rollback").catch(() => {});
    c.release();
  }
}

/** Like `as`, but expects the statement to fail; returns the error message. */
export async function asFails(userId: string | null, sql: string, params: unknown[] = []): Promise<string> {
  return as(userId, async (c) => {
    try {
      await c.query(sql, params);
    } catch (e) {
      return (e as Error).message;
    }
    throw new Error(`Expected failure but succeeded: ${sql}`);
  });
}

export async function today(): Promise<string> {
  const { rows } = await pool.query(`select app.today()::text as d`);
  return rows[0].d;
}

/** Business date offset from today in Nairobi, as yyyy-mm-dd. */
export async function day(offset: number): Promise<string> {
  const { rows } = await pool.query(`select (app.today() + $1::int)::text as d`, [offset]);
  return rows[0].d;
}

export async function idOf(table: string, name: string): Promise<string> {
  const { rows } = await pool.query(`select id from public.${table} where name = $1`, [name]);
  if (!rows[0]) throw new Error(`${table} ${name} not found`);
  return rows[0].id;
}

export async function addTruck(plate: string, base = "mombasa"): Promise<string> {
  const { rows } = await pool.query(
    `insert into public.trucks (plate, base_id) values ($1, $2)
       on conflict (plate) do update set base_id = excluded.base_id returning id`,
    [plate, base],
  );
  return rows[0].id;
}

export async function addJob(date: string, base: string): Promise<string> {
  const { rows } = await pool.query(
    `insert into public.allocation_jobs (date, base_id, client_id) values ($1, $2, (select id from public.clients where name = 'MSC')) returning id`,
    [date, base],
  );
  return rows[0].id;
}
