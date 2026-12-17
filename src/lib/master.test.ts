import { describe, expect, it } from "vitest";
import { differentGpsUnits, friendlyMasterError, likelyDuplicates, listFor, parseMaster } from "./master";

const form = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};
const BASES = ["mombasa", "nairobi"];

describe("checking what the admin typed", () => {
  it("tidies plates", () => {
    expect(parseMaster("truck", form({ name: "kdx 566 s", base_id: "mombasa", ownership: "hired" }), BASES)).toEqual({
      ok: true,
      values: { plate: "KDX566S", base_id: "mombasa", type: "other", ownership: "hired", usual_driver_id: null, usual_trailer_id: null, wialon_unit_id: null },
    });
    // the GPS unit: Wialon's number, spaces dropped
    const gps = parseMaster("truck", form({ name: "KDX573R", wialon_unit_id: " 30218 417 " }), BASES);
    expect(gps.ok && gps.values.wialon_unit_id).toBe("30218417");
    expect(parseMaster("truck", form({ name: "KDX573R", wialon_unit_id: "unit 5" }), BASES)).toEqual({
      ok: false,
      error: "The GPS unit ID is the number from Wialon, e.g. 30660269.",
    });
    expect(parseMaster("trailer", form({ name: "z" }), BASES)).toEqual({ ok: false, error: "Type the plate, e.g. KDX566S." });
  });
  it("tidies names and checks lists", () => {
    expect(parseMaster("driver", form({ name: "  Charles   Lejo ", phone: "0712" }), BASES)).toEqual({
      ok: true,
      values: { full_name: "Charles Lejo", phone: "0712", licence_no: null, base_id: null },
    });
    expect(parseMaster("client", form({ name: " " }), BASES)).toEqual({ ok: false, error: "Type the name." });
    expect(parseMaster("client", form({ name: "Roofings", free_hours: "4,5" }), BASES)).toEqual({ ok: true, values: { name: "Roofings", free_hours: "4.5" } });
    expect(parseMaster("client", form({ name: "Roofings", free_hours: "lots" }), BASES)).toMatchObject({ ok: false });
    expect(parseMaster("driver", form({ name: "A B", base_id: "kampala" }), BASES)).toEqual({ ok: false, error: "Choose a base from the list." });
    expect(parseMaster("cargo_type", form({ name: "Coils", default_unit_type: "coils" }), BASES)).toEqual({
      ok: true,
      values: { name: "Coils", default_unit_type: "coils" },
    });
  });
});

describe("likely duplicates", () => {
  const drivers = [
    { id: "1", name: "Charles Lejo" },
    { id: "2", name: "Peter Mwangi" },
    { id: "3", name: "Charles Lenjo" },
  ];
  it("spots typos, spacing and first names", () => {
    expect(likelyDuplicates("Charles Lenjo", drivers).map((d) => d.name)).toEqual(["Charles Lejo"]);
    expect(likelyDuplicates("Charles", drivers).map((d) => d.name)).toEqual(["Charles Lejo", "Charles Lenjo"]);
    expect(likelyDuplicates("M.S.C", [{ id: "m", name: "MSC" }, { id: "x", name: "MSK" }]).map((d) => d.name)).toEqual(["MSC", "MSK"]);
    expect(likelyDuplicates("KDX566S", [{ id: "a", name: "KDX 566S" }, { id: "b", name: "KDA300F" }]).map((d) => d.id)).toEqual(["a"]);
    expect(likelyDuplicates("Peter Mwangi", drivers)).toEqual([]);
  });
});

it("explains database errors", () => {
  expect(friendlyMasterError('duplicate key value violates unique constraint "trucks_wialon_unit_uniq"', listFor("truck"))).toBe(
    "That GPS unit is already linked to another truck.",
  );
  expect(friendlyMasterError("duplicate key value violates unique constraint", listFor("client"))).toBe(
    "There is already a client called that. Merge the two instead.",
  );
});

describe("trucks with different GPS units are not duplicates", () => {
  it("skips the pair only when both have a unit and they differ", () => {
    expect(differentGpsUnits({ wialon_unit_id: "101" }, { wialon_unit_id: "102" })).toBe(true);
    expect(differentGpsUnits({ wialon_unit_id: "101" }, { wialon_unit_id: "101" })).toBe(false);
    expect(differentGpsUnits({ wialon_unit_id: "101" }, { wialon_unit_id: null })).toBe(false);
    expect(differentGpsUnits({}, {})).toBe(false);
  });
});
