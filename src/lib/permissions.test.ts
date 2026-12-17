import { describe, expect, it } from "vitest";
import { PERMISSIONS, PERMISSION_LABEL, PRESETS, accessSummary, can, matchingPreset, myBases } from "./permissions";

const bases = [{ id: "mombasa" }, { id: "nairobi" }, { id: "naivasha" }];

describe("permissions", () => {
  it("labels every permission", () => {
    for (const p of PERMISSIONS) expect(PERMISSION_LABEL[p]).toBeTruthy();
  });
  it("matches presets whatever the order, else custom", () => {
    expect(matchingPreset(["reports", "shift.close", "shift.enter"], false)).toBe("clerk");
    expect(matchingPreset([...PRESETS.manager.permissions], true)).toBe("manager");
    expect(matchingPreset([...PRESETS.admin.permissions], true)).toBe("admin");
    expect(matchingPreset([...PRESETS.admin.permissions, "tracking"], true)).toBe("admin");
    expect(matchingPreset([...PRESETS.manager.permissions], false)).toBeNull();
    expect(matchingPreset(["shift.enter"], false)).toBeNull();
  });
  it("registers a dedicated tracking permission", () => {
    expect(PERMISSIONS).toContain("tracking");
    expect(PERMISSION_LABEL.tracking).toBe("Tracking workspace");
  });
  it("needs any one of the given permissions", () => {
    const a = { permissions: ["allocation.view"], bases: ["nairobi"], all_bases: false };
    expect(can(a, "allocation.view", "allocation.edit")).toBe(true);
    expect(can(a, "allocation.edit")).toBe(false);
  });
  it("lists the person's bases in base order", () => {
    expect(myBases({ permissions: [], bases: ["naivasha", "mombasa"], all_bases: false }, bases).map((b) => b.id)).toEqual(["mombasa", "naivasha"]);
    expect(myBases({ permissions: [], bases: [], all_bases: true }, bases)).toHaveLength(3);
  });
  it("summarises access for the users list", () => {
    const name = (id: string) => id.toUpperCase();
    expect(accessSummary({ permissions: [...PRESETS.dispatcher.permissions], bases: ["mombasa"], all_bases: false }, name)).toBe("Dispatcher · MOMBASA");
    expect(accessSummary({ permissions: ["reports"], bases: [], all_bases: true }, name)).toBe("1 permission · All bases");
  });
});
