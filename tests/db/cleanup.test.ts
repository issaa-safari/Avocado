import { beforeAll, describe, expect, it } from "vitest";
import { as, asFails, createUser, pool } from "./helpers";

// Stage 2C: old doors closed (the functions stay for the rollback), and a place's sites come from place_geofences.
let admin: string, dispatcher: string;

beforeAll(async () => {
  admin = await createUser("admin", null, "Admin 2C");
  dispatcher = await createUser("dispatcher", "mombasa", "Dispatcher 2C");
});

describe("retired functions", () => {
  it("signed-in users (even admins) can no longer call save_allocations, set_truck_status or job_file_search", async () => {
    for (const who of [admin, dispatcher]) {
      expect(await asFails(who, `select public.save_allocations('{}'::jsonb)`)).toMatch(/permission denied/);
      expect(await asFails(who, `select public.set_truck_status(gen_random_uuid(), null)`)).toMatch(/permission denied/);
      expect(await asFails(who, `select * from public.job_file_search('a')`)).toMatch(/permission denied/);
    }
    expect(await asFails(null, `select public.save_allocations('{}'::jsonb)`)).toMatch(/permission denied/);
  });

  it("the app's own paths still work: save_allocation_plan, set_truck_step and job_file_find", async () => {
    await as(dispatcher, async (c) => {
      const r = (await c.query(`select public.save_allocation_plan('{}'::jsonb) r`)).rows[0].r;
      expect(r.ok).toBe(false); // an empty plan is refused by the rules, not by permissions
      const s = (await c.query(`select public.set_truck_step(gen_random_uuid(), 'loading') r`)).rows[0].r;
      expect(s).toMatchObject({ ok: false, error: "You can't change this truck." });
      await c.query(`select * from public.job_file_find('x')`);
    });
  });

  it("the functions are kept (for the rollback) and say they are retired", async () => {
    const { rows } = await pool.query(
      `select p.proname, obj_description(p.oid, 'pg_proc') d from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname in ('save_allocations', 'set_truck_status', 'job_file_search') order by 1`,
    );
    expect(rows.map((r) => r.proname)).toEqual(["job_file_search", "save_allocations", "set_truck_status"]);
    expect(rows.every((r) => /Stage 2C/.test(r.d))).toBe(true);
  });
});

describe("a place's sites", () => {
  it("come from place_geofences; the old single column is marked as no longer used", async () => {
    const { rows } = await pool.query(
      `select count(*)::int n from public.places p
        where p.wialon_geofence_id is not null
          and not exists (select 1 from public.place_geofences g where g.place_id = p.id and g.wialon_geofence_id = p.wialon_geofence_id)`,
    );
    expect(rows[0].n).toBe(0);
    const c = await pool.query(`select col_description('public.places'::regclass, attnum) d from pg_attribute
                                 where attrelid = 'public.places'::regclass and attname = 'wialon_geofence_id'`);
    expect(c.rows[0].d).toMatch(/No longer used/);
  });
});
