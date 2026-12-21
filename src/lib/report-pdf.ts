// Builds the allocation and shift report PDFs with pdf-lib (plain JavaScript,
// runs in Cloudflare Workers). A4 portrait, grouped by job, with totals.
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import {
  allocationTotals,
  dayLabel,
  generatedLine,
  reportTitle,
  shiftTotals,
  truckTotals,
  type AllocationReport,
  type ProgressLine,
  type Report,
  type ShiftReport,
  type ShiftTruckRow,
} from "./reports";
import { shiftName } from "./shift";
import { formatDate } from "./dates";

const A4: [number, number] = [595.28, 841.89];
const M = 36; // margin
const BRAND = rgb(0x1e / 255, 0x40 / 255, 0xaf / 255);
const BRAND_LIGHT = rgb(0xdb / 255, 0xea / 255, 0xfe / 255);
const GREY = rgb(0.45, 0.47, 0.5);
const LINE = rgb(0.85, 0.87, 0.9);
const ZEBRA = rgb(0.97, 0.975, 0.98);
export const AMBER = rgb(0.71, 0.33, 0.04);
const BLACK = rgb(0.06, 0.09, 0.16);

/**
 * The standard PDF fonts only know Windows-1252 characters. Replace the few
 * others we use ("→", "✓") and drop anything else instead of failing.
 */
export function pdfSafe(s: string | null | undefined): string {
  if (!s) return "";
  return s
    .replace(/→/g, "->")
    .replace(/✓/g, "")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[^\x20-\x7E -ÿ–—•…€]/g, "?");
}

export type Col = { title: string; width: number; align?: "left" | "right"; bold?: boolean };

export class Writer {
  doc: PDFDocument;
  page!: PDFPage;
  y = 0;
  font!: PDFFont;
  bold!: PDFFont;
  private title: string;
  private header?: () => void; // repeated table header after a page break

  constructor(doc: PDFDocument, title: string) {
    this.doc = doc;
    this.title = title;
  }

  async init() {
    this.font = await this.doc.embedFont(StandardFonts.Helvetica);
    this.bold = await this.doc.embedFont(StandardFonts.HelveticaBold);
  }

  get width() {
    return A4[0] - 2 * M;
  }

  newPage(first = false) {
    this.page = this.doc.addPage(A4);
    this.y = A4[1] - M;
    if (!first) {
      this.text(`${this.title} (continued)`, M, this.y - 9, { size: 9, color: GREY });
      this.y -= 22;
      this.header?.();
    }
  }

  /** Make room for h points, starting a new page if needed. */
  need(h: number) {
    if (this.y - h < M + 24) this.newPage();
  }

  text(s: string, x: number, y: number, o: { size?: number; bold?: boolean; color?: ReturnType<typeof rgb> } = {}) {
    this.page.drawText(pdfSafe(s), { x, y, size: o.size ?? 9, font: o.bold ? this.bold : this.font, color: o.color ?? BLACK });
  }

  /** Split text into lines that fit `w` points (max `max` lines, last one cut with "…"). */
  wrap(s: string, w: number, size: number, bold = false, max = 3): string[] {
    const f = bold ? this.bold : this.font;
    const words = pdfSafe(s).split(" ").filter(Boolean);
    const lines: string[] = [];
    let cur = "";
    for (const word of words) {
      const next = cur ? `${cur} ${word}` : word;
      if (f.widthOfTextAtSize(next, size) <= w) cur = next;
      else {
        if (cur) lines.push(cur);
        cur = word;
        while (f.widthOfTextAtSize(cur, size) > w && cur.length > 1) {
          // a single very long word: hard-break it
          let i = cur.length - 1;
          while (i > 1 && f.widthOfTextAtSize(cur.slice(0, i), size) > w) i--;
          lines.push(cur.slice(0, i));
          cur = cur.slice(i);
        }
      }
    }
    if (cur) lines.push(cur);
    if (lines.length > max) {
      const kept = lines.slice(0, max);
      let last = kept[max - 1];
      while (last.length > 1 && f.widthOfTextAtSize(last + "…", size) > w) last = last.slice(0, -1);
      kept[max - 1] = last + "…";
      return kept;
    }
    return lines.length ? lines : [""];
  }

  /** Paragraph across the page. */
  para(s: string, o: { size?: number; bold?: boolean; color?: ReturnType<typeof rgb>; gap?: number } = {}) {
    const size = o.size ?? 9;
    for (const line of this.wrap(s, this.width, size, o.bold, 20)) {
      this.need(size + 3);
      this.text(line, M, this.y - size, { ...o, size });
      this.y -= size + 3;
    }
    this.y -= o.gap ?? 0;
  }

  table(cols: Col[], rows: { cells: string[]; color?: ReturnType<typeof rgb> }[]) {
    const size = 8.5;
    const pad = 4;
    const drawHeader = () => {
      this.need(18);
      this.page.drawRectangle({ x: M, y: this.y - 15, width: this.width, height: 15, color: BRAND_LIGHT });
      let x = M;
      for (const c of cols) {
        this.text(c.title, x + pad, this.y - 11, { size: 7.5, bold: true, color: BRAND });
        x += c.width;
      }
      this.y -= 15;
    };
    this.header = drawHeader;
    drawHeader();
    rows.forEach((row, ri) => {
      const wrapped = row.cells.map((c, i) => this.wrap(c, cols[i].width - 2 * pad, size, cols[i].bold));
      const h = Math.max(...wrapped.map((w) => w.length)) * (size + 2) + 6;
      if (this.y - h < M + 24) this.newPage(); // header is redrawn by newPage
      if (ri % 2 === 1) this.page.drawRectangle({ x: M, y: this.y - h, width: this.width, height: h, color: ZEBRA });
      let x = M;
      wrapped.forEach((lines, i) => {
        const c = cols[i];
        lines.forEach((line, li) => {
          const f = c.bold ? this.bold : this.font;
          const tx = c.align === "right" ? x + c.width - pad - f.widthOfTextAtSize(line, size) : x + pad;
          this.text(line, tx, this.y - 4 - (li + 1) * (size + 2) + 2, { size, bold: c.bold, color: row.color });
        });
        x += c.width;
      });
      this.y -= h;
      this.page.drawLine({ start: { x: M, y: this.y }, end: { x: M + this.width, y: this.y }, thickness: 0.4, color: LINE });
    });
    this.header = undefined;
    this.y -= 8;
  }

  /** Coloured bar with a job / group heading. */
  heading(title: string, right?: string) {
    this.need(22 + 15 + 20); // heading + table header + one row together
    this.page.drawRectangle({ x: M, y: this.y - 18, width: this.width, height: 18, color: BRAND });
    const rightW = right ? this.font.widthOfTextAtSize(pdfSafe(right), 8.5) + 8 : 0;
    const [t] = this.wrap(title, this.width - 12 - rightW, 10, true, 1);
    this.text(t, M + 6, this.y - 13, { size: 10, bold: true, color: rgb(1, 1, 1) });
    if (right) this.text(right, M + this.width - rightW + 2, this.y - 13, { size: 8.5, color: rgb(1, 1, 1) });
    this.y -= 22;
  }

  /** Big header on page 1. */
  banner(title: string, subtitle: string, generated: string) {
    this.text("AUTO TRUCKS LOGISTICS LIMITED", M, this.y - 9, { size: 8, bold: true, color: GREY });
    this.y -= 14;
    this.para(title, { size: 18, bold: true, color: BRAND });
    this.para(subtitle, { size: 11, bold: true });
    this.para(generated, { size: 8, color: GREY, gap: 6 });
    this.page.drawLine({ start: { x: M, y: this.y }, end: { x: M + this.width, y: this.y }, thickness: 1.5, color: BRAND });
    this.y -= 12;
  }

  /** Grey box with key figures. */
  totals(items: [string, string][]) {
    this.need(46);
    const w = this.width / items.length;
    this.page.drawRectangle({ x: M, y: this.y - 40, width: this.width, height: 40, color: ZEBRA, borderColor: LINE, borderWidth: 0.6 });
    items.forEach(([label, value], i) => {
      this.text(value, M + i * w + 8, this.y - 20, { size: 14, bold: true, color: BRAND });
      this.text(label, M + i * w + 8, this.y - 33, { size: 7.5, color: GREY });
    });
    this.y -= 52;
  }

  footers(left: string) {
    const pages = this.doc.getPages();
    pages.forEach((p, i) => {
      p.drawText(pdfSafe(left), { x: M, y: M - 14, size: 7, font: this.font, color: GREY });
      const right = `Page ${i + 1} of ${pages.length}`;
      p.drawText(right, { x: A4[0] - M - this.font.widthOfTextAtSize(right, 7), y: M - 14, size: 7, font: this.font, color: GREY });
    });
  }
}

async function start(r: Report) {
  const doc = await PDFDocument.create();
  const title = reportTitle(r);
  doc.setTitle(title);
  doc.setAuthor("Auto Trucks Logistics Limited");
  doc.setCreator("ops.autotrucks.co.ke");
  doc.setCreationDate(new Date(r.generatedAt));
  const w = new Writer(doc, title);
  await w.init();
  w.newPage(true);
  return w;
}

const route = (from: string | null, to: string | null) => (from || to ? `${from ?? "?"} -> ${to ?? "?"}` : "");

export async function allocationPdf(r: AllocationReport): Promise<Uint8Array> {
  const w = await start(r);
  w.banner(`${r.base.name} truck allocation`, r.shift ? `${dayLabel(r.date)}  |  ${r.shift} shift` : dayLabel(r.date), generatedLine(r));
  const tot = allocationTotals(r);
  w.totals([
    ["Jobs", String(tot.jobs)],
    ["Trucks allocated", String(tot.trucks)],
    ["Trucks not allocated", String(tot.notAllocated)],
  ]);

  if (!r.jobs.length) w.para(r.shift ? `No ${r.shift} shift allocation saved for this day.` : "No allocation saved for this day.", { size: 10, color: GREY, gap: 8 });
  r.jobs.forEach((j, i) => {
    w.heading(`${i + 1}. ${j.client ?? j.jobType ?? "Job"}`, `${j.trucks.length} truck${j.trucks.length === 1 ? "" : "s"}`);
    const info = [j.client ? j.jobType : null, j.status, j.vessel && `Vessel: ${j.vessel}`, j.cargo && `Cargo: ${j.cargo}`, route(j.from, j.to)]
      .filter(Boolean)
      .join("  |  ");
    if (info) w.para(info, { size: 9 });
    if (j.note) w.para(`Note: ${j.note}`, { size: 9, color: AMBER });
    w.y -= 2;
    w.table(
      [
        { title: "#", width: 22, align: "right" },
        { title: "TRUCK", width: 70, bold: true },
        { title: "TRAILER", width: 62 },
        { title: "DRIVER", width: 120 },
        { title: "STATUS", width: 72 },
        { title: "REMARKS", width: w.width - 346 },
      ],
      j.trucks.length
        ? j.trucks.map((t, k) => ({
            cells: [String(k + 1), t.plate, t.trailer ?? "", t.driver ?? "", t.status ?? j.status ?? "", [t.atClient, t.remarks].filter(Boolean).join("  |  ")],
          }))
        : [{ cells: ["", "No trucks", "", "", "", ""], color: GREY }],
    );
  });

  w.need(40);
  w.para(`Trucks not allocated (${r.notAllocated.length})`, { size: 11, bold: true, color: BRAND });
  w.para(r.notAllocated.length ? r.notAllocated.join(",  ") : "None: every active truck of the base is allocated.", { size: 9, gap: 4 });
  if (r.stillOut?.length) progressTable(w, `Still out from earlier days (${r.stillOut.length})`, r.stillOut);

  w.footers(`Auto Trucks Ops  |  ${reportTitle(r)}  |  ${generatedLine(r)}`);
  return w.doc.save();
}

function shiftRows(trucks: ShiftTruckRow[]) {
  const rows: { cells: string[]; color?: ReturnType<typeof rgb> }[] = [];
  trucks.forEach((t, k) => {
    if (!t.lines.length) {
      rows.push({ cells: [String(k + 1), t.plate, t.driver ?? "", "-", "", "", "", "", "Not reported"], color: AMBER });
      return;
    }
    t.lines.forEach((l, li) => {
      const units =
        l.unitType && l.units ? `${l.units} ${l.unitType === "containers" ? "cont." : l.unitType === "coils" ? "coils" : "bags"}` : "";
      rows.push({
        cells: [
          li === 0 ? String(k + 1) : "",
          li === 0 ? t.plate : "",
          li === 0 ? (t.driver ?? "") : "",
          l.onRoad ? "On road" : l.trips === 0 ? "NIL" : String(l.trips),
          units,
          l.dn ?? "",
          l.container ?? "",
          l.weight != null ? String(l.weight) : "",
          l.remarks ?? "",
        ],
      });
    });
    if (t.lines.length > 1) {
      const tt = truckTotals(t.lines);
      rows.push({ cells: ["", "", "Total", String(tt.trips), tt.units ? String(tt.units) : "", "", "", tt.weight ? String(tt.weight) : "", ""], color: BRAND });
    }
  });
  return rows;
}

export async function shiftPdf(r: ShiftReport): Promise<Uint8Array> {
  const w = await start(r);
  w.banner(`${r.base.name} shift report`, `${dayLabel(r.date)}  |  ${shiftName(r.shift)}`, generatedLine(r));
  const tot = shiftTotals(r);
  const figures: [string, string][] = [
    ["Trips", String(tot.trips)],
    ["Trucks reported", `${tot.reported} / ${tot.allocated}`],
  ];
  if (tot.containers) figures.push(["Containers", String(tot.containers)]);
  if (tot.coils) figures.push(["Coils", String(tot.coils)]);
  if (tot.bags) figures.push(["Bags", String(tot.bags)]);
  if (tot.weight) figures.push(["Tonnes", String(tot.weight)]);
  w.totals(figures);

  const cols = (): Col[] => [
    { title: "#", width: 18, align: "right" },
    { title: "TRUCK", width: 58, bold: true },
    { title: "DRIVER", width: 84 },
    { title: "TRIPS", width: 34, align: "right" },
    { title: "UNITS", width: 52 },
    { title: "DN / GP", width: 64 },
    { title: "CONTAINER", width: 72 },
    { title: "TONNES", width: 40, align: "right" },
    { title: "REMARKS", width: w.width - 422 },
  ];

  if (!r.groups.length && !r.others.length) w.para("No trucks allocated or reported for this shift.", { size: 10, color: GREY, gap: 8 });
  for (const g of r.groups) {
    const trips = g.trucks.reduce((s, t) => s + truckTotals(t.lines).trips, 0);
    w.heading(g.title, `${trips} trip${trips === 1 ? "" : "s"}`);
    const info = [g.jobType, g.route?.replace(/→/g, "->")].filter(Boolean).join("  |  ");
    if (info) w.para(info, { size: 9 });
    w.y -= 2;
    w.table(cols(), shiftRows(g.trucks));
  }
  if (r.others.length) {
    w.heading("Not on allocation", `${r.others.length} truck${r.others.length === 1 ? "" : "s"}`);
    w.table(cols(), shiftRows(r.others));
  }
  if (tot.notReported.length) {
    w.need(40);
    w.para(`Allocated but not reported (${tot.notReported.length})`, { size: 11, bold: true, color: AMBER });
    w.para(tot.notReported.join(",  "), { size: 9 });
  }
  const here = (r.progress ?? []).filter((p) => !p.from);
  const out = (r.progress ?? []).filter((p) => p.from);
  if (here.length) progressTable(w, `Delivery trucks (${here.length})`, here);
  if (out.length) progressTable(w, `Still out from earlier days (${out.length})`, out);

  w.footers(`Auto Trucks Ops  |  ${reportTitle(r)}  |  ${generatedLine(r)}`);
  return w.doc.save();
}

/** Stage 2B: trucks with their step and time at the client. */
function progressTable(w: Awaited<ReturnType<typeof start>>, title: string, rows: ProgressLine[]) {
  w.heading(title, "");
  w.table(
    [
      { title: "TRUCK", width: 70, bold: true },
      { title: "CLIENT", width: 130 },
      { title: "STEP", width: 90 },
      { title: "FROM", width: 48 },
      { title: "AT THE CLIENT", width: w.width - 338 },
    ],
    rows.map((p) => ({ cells: [p.plate, p.client ?? "", p.step, p.from ? formatDate(p.from).slice(0, 5) : "", p.atClient ?? ""] })),
  );
}

export function reportPdf(r: Report): Promise<Uint8Array> {
  return r.kind === "allocation" ? allocationPdf(r) : shiftPdf(r);
}
