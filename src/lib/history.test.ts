import { unzipSync, strFromU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { ALLOCATION_COLUMNS, TRIP_COLUMNS, cellText, exportFileName, guardFormula, likeTerm, parseFilters, toCsv, type Column } from "./history";
import { colName, excelDate, excelDateTime, toXlsx } from "./xlsx";

const today = "2026-12-06";

describe("history filters", () => {
  it("defaults to the last 7 days of trips", () => {
    expect(parseFilters({}, today)).toMatchObject({ kind: "trips", from: "2026-11-30", to: "2026-12-06", base: null, truck: "" });
  });
  it("swaps dates typed the wrong way round and caps a search at a year", () => {
    expect(parseFilters({ from: "2026-12-06", to: "2026-12-01" }, today)).toMatchObject({ from: "2026-12-01", to: "2026-12-06" });
    expect(parseFilters({ from: "2020-01-01", to: "2026-12-06" }, today).from).toBe("2025-12-06");
  });
  it("cleans typed text", () => {
    const f = parseFilters({ kind: "allocations", truck: " kdx 566s ", q: "  7276 " }, today);
    expect(f).toMatchObject({ kind: "allocations", truck: "KDX566S", q: "7276" });
    expect(likeTerm("50%_off,(x)")).toBe("%50\\%\\_off  x %");
  });
});

const COLS: Column[] = [
  { key: "date", label: "Date", type: "date" },
  { key: "name", label: "Name" },
  { key: "n", label: "Trips", type: "number" },
  { key: "ok", label: "On allocation", type: "bool" },
];

describe("CSV", () => {
  it("has a BOM, dd/mm/yyyy dates and quoted text", () => {
    const csv = toCsv(COLS, [{ date: "2026-12-06", name: 'Lejo, "Charles"', n: 3, ok: true }]);
    expect(csv.startsWith("﻿")).toBe(true);
    expect(csv.slice(1)).toBe('Date,Name,Trips,On allocation\r\n06/12/2026,"Lejo, ""Charles""",3,Yes\r\n');
  });
  it("stops text running as a formula in Excel", () => {
    expect(guardFormula("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(guardFormula("-5")).toBe("'-5");
    expect(guardFormula("MSCU1234567")).toBe("MSCU1234567");
    expect(toCsv(COLS, [{ name: "@SUM(A1)", n: 2 }])).toContain(",'@SUM(A1),2,");
  });
  it("names the file after the search", () => {
    expect(exportFileName(parseFilters({}, today), "xlsx")).toBe("AutoTrucks-trips-2026-11-30-to-2026-12-06.xlsx");
  });
});

describe("Excel", () => {
  it("column letters and date numbers", () => {
    expect([colName(0), colName(25), colName(26), colName(27)]).toEqual(["A", "Z", "AA", "AB"]);
    expect(excelDate("2026-12-06")).toBe(46362);
    expect(excelDateTime("2026-12-06T09:00:00Z")).toBeCloseTo(46362.5); // 12:00 in Nairobi
  });
  it("writes a workbook with a bold frozen header, real dates and numbers", () => {
    const zip = unzipSync(toXlsx("Trips", TRIP_COLUMNS, [{ date: "2026-12-06", truck: "KDX566S", trips: 3, remarks: "=1+1 & <ok>" }]));
    expect(Object.keys(zip).sort()).toEqual(
      ["[Content_Types].xml", "_rels/.rels", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/workbook.xml", "xl/worksheets/sheet1.xml"].sort(),
    );
    const sheet = strFromU8(zip["xl/worksheets/sheet1.xml"]);
    expect(sheet).toContain('state="frozen"');
    expect(sheet).toContain('<c r="A1" s="1" t="inlineStr"><is><t>Date</t></is></c>');
    expect(sheet).toContain('<c r="A2" s="2"><v>46362</v></c>');
    expect(sheet).toContain('<c r="K2"><v>3</v></c>');
    expect(sheet).toContain("=1+1 &amp; &lt;ok&gt;"); // stays text, never a formula
    expect(sheet).not.toContain("<f>");
    expect(strFromU8(zip["xl/styles.xml"])).toContain('formatCode="dd/mm/yyyy"');
  });
});

it("shows NIL and change reasons in words", () => {
  const nil = TRIP_COLUMNS.find((c) => c.key === "nil_reason")!;
  const why = ALLOCATION_COLUMNS.find((c) => c.key === "change_reason")!;
  expect(cellText(nil, "waiting")).toBe("Waiting at port");
  expect(cellText(nil, null)).toBe("");
  expect(cellText(why, "wrong_entry")).toBe("Wrong entry");
});
