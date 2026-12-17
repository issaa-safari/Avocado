import { describe, expect, it } from "vitest";
import { closest, isStrong, nameKey, nameScore, notOwnerReason, trailerPlate } from "./ethos-names";

const CLIENTS = [
  "APEX STEEL ROLLING MILL", "AUTOPORTS", "CRSG", "GREEN EYE ENERGY", "HANANN INVESTMENT COMPANY LTD",
  "JIOGRAFIA KENYA HOLDING COMPANY LTD", "MAISHA MINERAL FERTILIZER", "MOODY", "MSC", "NATIONAL CEMENT", "NFT",
  "ROOFINGS ROLLING MILLS UG", "RVP", "SONGHONG", "SUMCOR INDUSTRIES LTD", "SUNANA BENNY", "YOUFA",
];
const pick = (n: string) => closest(n, CLIENTS, (c) => c)?.item ?? null;

describe("nameKey", () => {
  it("ignores capitals, spaces and punctuation", () => {
    expect(nameKey("Green Eye Energy Epz Limited")).toBe("GREENEYEENERGYEPZLIMITED");
    expect(nameKey("SEYANI STEEL LIMITED,")).toBe(nameKey("seyani steel limited"));
  });
});

describe("closest client (real Ethos spellings)", () => {
  it.each([
    ["Green Eye Energy Epz Limited", "GREEN EYE ENERGY"],
    ["Maisha Minerals & Fertilizers Ltd", "MAISHA MINERAL FERTILIZER"],
    ["National Cement", "NATIONAL CEMENT"],
    ["youfa", "YOUFA"],
    ["SONGHONG FREIGHT SERVICES LIMITED", "SONGHONG"],
    ["SUNANA BENNY ENTERPRISES LIMITED", "SUNANA BENNY"],
    ["ROOFINGS ROLLING MILLS LIMITED", "ROOFINGS ROLLING MILLS UG"],
    ["HANAN INVESTMENT COMPANY", "HANANN INVESTMENT COMPANY LTD"],
    ["JIOGRAPHIA KENYA HOLDING LIMTED", "JIOGRAFIA KENYA HOLDING COMPANY LTD"],
  ])("%s -> %s", (ethos, client) => {
    expect(pick(ethos)).toBe(client);
  });

  it.each(["ABDI", "Cash Customer", "KTDA", "Tatu City", "OCP KENYA", "Cargo King"])("%s has no close client", (ethos) => {
    expect(pick(ethos)).toBeNull();
  });

  it("does not take APEX STEEL LIMITED for a perfect match", () => {
    const c = closest("APEX STEEL LIMITED", CLIENTS, (c) => c);
    expect(c?.exact).toBe(false);
  });

  it("scores the same name 1", () => {
    expect(nameScore("msc", "MSC")).toBe(1);
  });
});

describe("not cargo owners", () => {
  it.each([
    ["I&M Bank", "A bank"],
    ["MASHREQ BANK PSC", "A bank"],
    ["ARAB BANK (SWITZERLAND) LTD", "A bank"],
    ["TO ORDER", "\"TO ORDER\""],
    ["Autoports Msa KES AC", "Autoports"],
    ["AUTO PORTS FREIGHT TERMINALS LTD - Msa", "Autoports"],
  ])("%s", (n, why) => expect(notOwnerReason(n)).toBe(why));

  it("leaves others alone", () => {
    expect(notOwnerReason("SPEARS LOGISTICS LIMITED")).toBeNull();
    expect(notOwnerReason("Portside")).toBeNull();
  });
});

describe("drivers", () => {
  const OPS = ["Charles Lenjo", "Erick Koech", "Joseph Kahindi", "Jackson Beja", "Alex Abunga"];
  it("finds the Ops driver despite capitals and a typo", () => {
    expect(closest("ERICK KOECH", OPS, (x) => x)?.item).toBe("Erick Koech");
    expect(closest("Charles Lejo", OPS, (x) => x)?.item).toBe("Charles Lenjo");
    expect(closest("ALEX ABUNGA", OPS, (x) => x)?.exact).toBe(true);
  });
  it("does not pair a first name only with a full name as exact", () => {
    const c = closest("Michael", ["Michael Mwalili"], (x) => x);
    expect(c?.exact ?? false).toBe(false);
  });
});

describe("trailerPlate", () => {
  it("removes spaces", () => expect(trailerPlate("zj 3227")).toBe("ZJ3227"));
});

describe("one-tap Yes only for strong matches", () => {
  it("Victor (first name only) and SHANI ALI are not offered for a one-tap Yes", () => {
    expect(isStrong(closest("VICTOR ONDORO", ["Victor"], (x) => x))).toBe(false);
    expect(isStrong(closest("ALI MOHAMMED", ["SHANI ALI"], (x) => x))).toBe(false);
  });
  it("same name and real spellings are", () => {
    expect(isStrong(closest("ERICK KOECH", ["Erick Koech"], (x) => x))).toBe(true);
    expect(isStrong(closest("Green Eye Energy Epz Limited", CLIENTS, (x) => x))).toBe(true);
    expect(isStrong(closest("Maisha Minerals & Fertilizers Ltd", CLIENTS, (x) => x))).toBe(true);
  });
});
