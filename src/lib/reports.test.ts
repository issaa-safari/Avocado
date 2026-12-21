import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { allocationPdf, pdfSafe, shiftPdf } from "./report-pdf";
import {
  allocationText,
  dayLabel,
  reportFileName,
  reportTitle,
  shiftText,
  shiftTotals,
  type AllocationReport,
  type ShiftReport,
} from "./reports";

const base = { id: "mombasa", name: "Mombasa" };
const meta = { date: "2026-12-06", base, generatedAt: "2026-12-06T05:30:00Z", generatedBy: "Majohn" };

const alloc: AllocationReport = {
  ...meta,
  kind: "allocation",
  jobs: [
    {
      client: "HANANN INVESTMENT COMPANY LTD",
      jobType: "Transport / Delivery",
      status: "Allocated",
      vessel: "MSC ANNA",
      cargo: "Coils",
      from: "PORT",
      to: "NAIVASHA ICD",
      note: "Load after 10am",
      trucks: [
        { plate: "KDX563S", trailer: "ZJ3202", driver: "Peter Otieno", remarks: null },
        { plate: "KDX572R", trailer: null, driver: "John Kamau", remarks: "fuel first" },
      ],
    },
    { client: null, jobType: "Standby", status: "Standby", vessel: null, cargo: null, from: null, to: "YARD", note: null, trucks: [] },
  ],
  notAllocated: ["KDX566S", "KDA911A"],
};

const shift: ShiftReport = {
  ...meta,
  kind: "shift",
  shift: "3rd",
  groups: [
    {
      title: "MSC · MSC ANNA",
      route: "PORT → BERTH 11",
      jobType: "Container Shunting",
      trucks: [
        {
          plate: "KDX563S",
          driver: "Peter Otieno",
          lines: [
            { trips: 1, units: 1, unitType: "containers", dn: "7401", container: "MSCU1234567", weight: 28.5, remarks: null },
            { trips: 1, units: 1, unitType: "containers", dn: "7402", container: "MSCU7654321", weight: 27, remarks: null },
          ],
        },
        { plate: "KDX572R", driver: "John Kamau", lines: [{ trips: 0, units: null, unitType: null, dn: null, container: null, weight: null, remarks: "breakdown" }] },
        { plate: "KDA300F", driver: "Ali Hassan", lines: [] },
      ],
    },
  ],
  others: [{ plate: "KDX566S", driver: null, lines: [{ trips: 2, units: 1280, unitType: "bags", dn: null, container: null, weight: null, remarks: null }] }],
};

describe("WhatsApp text", () => {
  it("allocation: one block per job, totals, trucks not allocated, link", () => {
    expect(allocationText(alloc, "https://ops.autotrucks.co.ke/r/abc")).toBe(
      [
        "*AUTO TRUCKS – MOMBASA ALLOCATION*",
        "*Sun 06/12/2026*",
        "",
        "*1. HANANN INVESTMENT COMPANY LTD*",
        "Transport / Delivery · MSC ANNA · Coils",
        "PORT → NAIVASHA ICD",
        "_Load after 10am_",
        "• KDX563S / ZJ3202 – Peter Otieno",
        "• KDX572R – John Kamau (fuel first)",
        "",
        "*2. Standby*",
        "Standby",
        "? → YARD",
        "• _no trucks_",
        "",
        "*Total: 2 jobs · 2 trucks*",
        "Not allocated (2): KDX566S, KDA911A",
        "",
        "PDF: https://ops.autotrucks.co.ke/r/abc",
      ].join("\n"),
    );
  });

  it("allocation: a truck's own status shows next to it", () => {
    const r: AllocationReport = {
      ...alloc,
      jobs: [{ ...alloc.jobs[0], status: "On Way", trucks: [{ ...alloc.jobs[0].trucks[0], status: "Arrived" }, alloc.jobs[0].trucks[1]] }],
    };
    const text = allocationText(r);
    expect(text).toContain("• KDX563S / ZJ3202 – Peter Otieno · *Arrived*");
    expect(text).toContain("• KDX572R – John Kamau (fuel first)");
  });

  it("shift: trucks with trips, NIL, not reported, not on allocation, totals", () => {
    expect(shiftText(shift)).toBe(
      [
        "*AUTO TRUCKS – MOMBASA SHIFT REPORT*",
        "*Sun 06/12/2026 · 3rd shift*",
        "",
        "*MSC · MSC ANNA* (PORT → BERTH 11)",
        "• KDX563S – 2 trips · 2 containers (GP 7401, GP 7402, MSCU1234567, MSCU7654321)",
        "• KDX572R – NIL _breakdown_",
        "• KDA300F – _not reported_",
        "",
        "*Not on allocation*",
        "• KDX566S – 2 trips · 1280 bags",
        "",
        "*Total: 4 trips* · 2 containers · 1280 bags · 55.5 t",
        "Reported 2 of 3 allocated trucks",
        "Not reported (1): KDA300F",
      ].join("\n"),
    );
  });

  it("totals", () => {
    expect(shiftTotals(shift)).toMatchObject({ trips: 4, containers: 2, bags: 1280, weight: 55.5, reported: 2, allocated: 3, others: 1 });
  });

  it("names", () => {
    expect(dayLabel("2026-12-07")).toBe("Mon 07/12/2026");
    expect(reportFileName(alloc)).toBe("AutoTrucks-Mombasa-allocation-2026-12-06.pdf");
    expect(reportFileName(shift)).toBe("AutoTrucks-Mombasa-3rd-shift-2026-12-06.pdf");
    const nbi = { ...shift, base: { id: "nairobi", name: "Nairobi" }, shift: "Day" };
    expect(reportFileName(nbi)).toBe("AutoTrucks-Nairobi-whole-day-2026-12-06.pdf");
    expect(reportTitle(nbi)).toBe("Nairobi whole day report 06/12/2026");
    expect(reportTitle(shift)).toBe("Mombasa 3rd shift report 06/12/2026");
  });
});

describe("PDF", () => {
  it("replaces characters the PDF fonts can't show", () => {
    expect(pdfSafe("PORT → BERTH 11 ✓")).toBe("PORT -> BERTH 11 ");
    expect(pdfSafe("Café – “ok”\nnext")).toBe('Café – "ok" next');
    expect(pdfSafe("中")).toBe("?");
  });

  it("builds an allocation PDF", async () => {
    const bytes = await allocationPdf(alloc);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getTitle()).toBe("Mombasa allocation 06/12/2026");
    expect(new TextDecoder("latin1").decode(bytes.slice(0, 5))).toBe("%PDF-");
  });

  it("runs onto more pages for a big fleet", async () => {
    const big: AllocationReport = {
      ...alloc,
      jobs: Array.from({ length: 12 }, (_, i) => ({
        ...alloc.jobs[0],
        client: `CLIENT ${i}`,
        trucks: Array.from({ length: 10 }, (_, k) => ({ plate: `KDX${i}${k}0A`, trailer: "ZJ3202", driver: "A Very Long Driver Name Here", remarks: "x ".repeat(80) })),
      })),
    };
    const doc = await PDFDocument.load(await allocationPdf(big));
    expect(doc.getPageCount()).toBeGreaterThan(3);
  });

  it("builds a shift PDF", async () => {
    const doc = await PDFDocument.load(await shiftPdf(shift));
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getTitle()).toBe("Mombasa 3rd shift report 06/12/2026");
  });

  it("Stage 2B: time at the client and trucks still out go in both PDFs and the WhatsApp text", async () => {
    const still = [{ plate: "KDX563S", client: "KTDA", step: "Arrived", atClient: "Inside 3 h (GPS)", from: "2026-12-05" }];
    const a: AllocationReport = {
      ...alloc,
      jobs: [{ ...alloc.jobs[0], trucks: [{ ...alloc.jobs[0].trucks[0], atClient: "Queue 2 h · Inside 5 h (GPS)" }] }],
      stillOut: still,
    };
    expect((await PDFDocument.load(await allocationPdf(a))).getPageCount()).toBe(1);
    const text = allocationText(a);
    expect(text).toContain("· Queue 2 h · Inside 5 h (GPS)");
    expect(text).toContain("*Still out from earlier days (1)*\n• KDX563S – KTDA · Arrived · Inside 3 h (GPS) · from 05/12");
    const sh: ShiftReport = { ...shift, progress: [{ plate: "KDA300F", client: "MAISHA", step: "Offloaded, Breakdown", atClient: "At the client 3 h (from staff)", from: null }, ...still] };
    expect((await PDFDocument.load(await shiftPdf(sh))).getPageCount()).toBeGreaterThan(0);
    expect(shiftText(sh)).toContain("*Delivery trucks*\n• KDA300F – MAISHA · Offloaded, Breakdown · At the client 3 h (from staff)");
  });

  it("builds empty reports", async () => {
    expect((await PDFDocument.load(await allocationPdf({ ...alloc, jobs: [], notAllocated: [] }))).getPageCount()).toBe(1);
    expect((await PDFDocument.load(await shiftPdf({ ...shift, groups: [], others: [] }))).getPageCount()).toBe(1);
  });
});
