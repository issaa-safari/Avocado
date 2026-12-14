import { beforeAll, describe, expect, it } from "vitest";
import { addTruck, as, asFails, createUser } from "./helpers";

// Trucks link to their GPS unit in Wialon (trucks.wialon_unit_id); one unit per truck.
let admin: string;
const T: Record<string, string> = {};

beforeAll(async () => {
  admin = await createUser("admin", null, "GPS Admin");
  for (const p of ["KGP101A", "KGP102A"]) T[p] = await addTruck(p, "mombasa");
});

describe("GPS units", () => {
  it("an admin links a truck to a Wialon unit", async () => {
    await as(admin, async (c) => {
      await c.query(`update public.trucks set wialon_unit_id = '30660269' where id = $1`, [T.KGP101A]);
      const { rows } = await c.query(`select wialon_unit_id from public.trucks where id = $1`, [T.KGP101A]);
      expect(rows[0].wialon_unit_id).toBe("30660269");
    });
  });

  it("one unit can't be on two trucks, and the ID is Wialon's number", async () => {
    const twice = await as(admin, async (c) => {
      await c.query(`update public.trucks set wialon_unit_id = '30660270' where id = $1`, [T.KGP101A]);
      try {
        await c.query(`update public.trucks set wialon_unit_id = '30660270' where id = $1`, [T.KGP102A]);
      } catch (e) {
        return (e as Error).message;
      }
      return "";
    });
    expect(twice).toMatch(/trucks_wialon_unit_uniq/);
    expect(await asFails(admin, `update public.trucks set wialon_unit_id = 'abc' where id = $1`, [T.KGP102A])).toMatch(
      /trucks_wialon_unit_digits/,
    );
  });
});
