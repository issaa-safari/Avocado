// Builds a fresh test database: Supabase shim + every migration + seed.
// Used as vitest globalSetup. Needs TEST_DATABASE_URL pointing at a Postgres
// server where the user may create databases, e.g.
//   postgres://postgres:postgres@localhost:5432/postgres
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";

export const TEST_DB = "autotrucks_test";

export function adminUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      "TEST_DATABASE_URL is not set. Example: postgres://postgres:postgres@localhost:5432/postgres",
    );
  }
  return url;
}

export function testDbUrl(): string {
  const u = new URL(adminUrl());
  u.pathname = `/${TEST_DB}`;
  return u.toString();
}

const root = join(__dirname, "..", "..");

export default async function setup() {
  const admin = new Client({ connectionString: adminUrl() });
  await admin.connect();
  await admin.query(`drop database if exists ${TEST_DB} with (force)`);
  await admin.query(`create database ${TEST_DB}`);
  await admin.end();

  const db = new Client({ connectionString: testDbUrl() });
  await db.connect();
  try {
    await db.query(readFileSync(join(root, "tests/db/supabase-shim.sql"), "utf8"));
    const dir = join(root, "supabase/migrations");
    for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
      try {
        await db.query(readFileSync(join(dir, f), "utf8"));
      } catch (e) {
        throw new Error(`Migration ${f} failed: ${(e as Error).message}`);
      }
    }
    const seed = readFileSync(join(root, "supabase/seed.sql"), "utf8");
    await db.query(seed);
    await db.query(seed); // seed must be idempotent
    // Tests also use Naivasha as a shift base, so their counts never clash with Mombasa's.
    // Nairobi stays without shifts (tests/db/shift-close.test.ts checks it is refused).
    await db.query(`update public.bases set has_shifts = true where id = 'naivasha'`);
  } finally {
    await db.end();
  }
}
