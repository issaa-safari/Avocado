import { describe, expect, it } from "vitest";
import { closestPlates, editDistance, normalizePlate, plateWarning } from "./plates";

describe("plates (rule 6)", () => {
  it("normalises 'kdx 566 s' -> KDX566S", () => {
    expect(normalizePlate("kdx 566 s")).toBe("KDX566S");
    expect(normalizePlate(" kdx-566s ")).toBe("KDX566S");
    expect(normalizePlate("zj 3202")).toBe("ZJ3202");
  });
  it("accepts Kenyan formats and warns on others", () => {
    expect(plateWarning("KDX566S", "truck")).toBeNull();
    expect(plateWarning("ZJ3202", "trailer")).toBeNull();
    expect(plateWarning("KDX56S", "truck")).toMatch(/doesn't look like a Kenyan truck plate/);
    expect(plateWarning("UBA123X", "truck")).toMatch(/Kenyan/);
    expect(plateWarning("KDX566S", "trailer")).toMatch(/trailer/);
  });
  it("suggests the closest fleet plate: KDX672R -> KDX572R?", () => {
    const fleet = ["KDX572R", "KDX563S", "KDX566S", "KDV655V", "KCZ001A"];
    expect(closestPlates("KDX672R", fleet)).toEqual(["KDX572R"]);
    expect(closestPlates("kdx 565 s", fleet)).toEqual(["KDX563S", "KDX566S"]);
    expect(closestPlates("KDX572R", fleet)).toEqual([]); // exact match is not a suggestion
    expect(closestPlates("KBQ999Z", fleet)).toEqual([]);
  });
  it("counts swapped neighbours as one edit", () => {
    expect(editDistance("KDX566S", "KDX656S")).toBe(1);
    expect(editDistance("KDX566S", "KDX566S")).toBe(0);
  });
});
