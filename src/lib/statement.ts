// Monthly waiting-time statement per client: visits, hours on site, hours over the free time.
import type { Column } from "./history";
import type { WaitingRow } from "./gps-data";
import { formatDateTime } from "./dates";
import { hoursText, siteName } from "./gps";
import { AMBER, Writer } from "./report-pdf";
import { VISIT_STATUS } from "./sites";
import { PDFDocument } from "pdf-lib";

export type Statement = {
  client: string;
  month: string; // YYYY-MM
  freeHours: number | null;
  /** visits at the client's gates / yards (charged to this client; for "all sites", every customer visit) */
  rows: WaitingRow[];
  /** time in the queue outside the gate: shown apart, not charged */
  queue: WaitingRow[];
  /** true for "All customer sites": each row says whose visit it was */
  all?: boolean;
  generatedAt: string;
  generatedBy: string;
};

const MONTH = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
export const monthLabel = (month: string) => MONTH.format(new Date(`${month}-01T00:00:00Z`));

export function statementTotals(rows: WaitingRow[]) {
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return {
    visits: rows.length,
    hours: r2(rows.reduce((s, r) => s + r.hours, 0)),
    over: r2(rows.reduce((s, r) => s + r.over, 0)),
    visitsOver: rows.filter((r) => r.over > 0).length,
  };
}

export const STATEMENT_COLUMNS: Column[] = [
  { key: "plate", label: "Truck", width: 11 },
  { key: "site", label: "Site", width: 28 },
  { key: "arrived_at", label: "Arrived", type: "datetime", width: 17 },
  { key: "left_at", label: "Left", type: "datetime", width: 17 },
  { key: "hours", label: "Hours on site", type: "number", width: 13 },
  { key: "free_hours", label: "Free hours", type: "number", width: 11 },
  { key: "over", label: "Hours over", type: "number", width: 11 },
  { key: "where", label: "Gate or queue", width: 13 },
  { key: "whose", label: "Client / status", width: 26 },
];

/** Whose visit it was, in words: the client, or why there is none. */
export const whoseText = (r: WaitingRow) => r.client ?? VISIT_STATUS[r.status].label;

export function statementCells(rows: WaitingRow[]) {
  return rows.map((r) => ({
    plate: r.plate,
    site: siteName(r.site),
    arrived_at: r.arrived_at,
    left_at: r.ongoing ? null : r.left_at,
    hours: r.hours,
    free_hours: r.free_hours,
    over: r.over,
    where: r.role === "queue" ? "Queue" : "Gate / yard",
    whose: whoseText(r),
  }));
}

export const statementFileName = (s: Pick<Statement, "client" | "month">, ext: string) =>
  `waiting-time-${s.client.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}-${s.month}.${ext}`;

const fmt = (ts: string) => formatDateTime(ts);

export async function statementPdf(s: Statement): Promise<Uint8Array> {
  const title = `Waiting time statement: ${s.client}`;
  const w = new Writer(await PDFDocument.create(), title);
  await w.init();
  w.newPage(true);
  w.banner(
    title,
    `${monthLabel(s.month)}${s.freeHours != null ? ` · free time ${hoursText(s.freeHours)} per visit` : ""}`,
    `Generated ${fmt(s.generatedAt)} by ${s.generatedBy} · times from GPS (Wialon), Nairobi time`,
  );
  const t = statementTotals(s.rows);
  w.totals([
    ["Visits", String(t.visits)],
    ["Hours on site", hoursText(t.hours)],
    ["Visits over free time", String(t.visitsOver)],
    ["Hours over free time", hoursText(t.over)],
  ]);
  const W = w.width;
  w.table(
    [
      { title: "TRUCK", width: W * 0.12, bold: true },
      { title: "SITE", width: W * 0.24 },
      { title: "ARRIVED", width: W * 0.17 },
      { title: "LEFT", width: W * 0.17 },
      { title: "ON SITE", width: W * 0.1, align: "right" },
      { title: "FREE", width: W * 0.09, align: "right" },
      { title: "OVER", width: W * 0.11, align: "right", bold: true },
    ],
    s.rows.map((r) => ({
      cells: [
        r.plate,
        s.all ? `${siteName(r.site)} (${whoseText(r)})` : siteName(r.site),
        fmt(r.arrived_at),
        r.ongoing ? "still there" : fmt(r.left_at),
        hoursText(r.hours),
        hoursText(r.free_hours),
        r.over > 0 ? hoursText(r.over) : "-",
      ],
      color: r.over > 0 ? AMBER : undefined,
    })),
  );
  if (!s.rows.length) w.para("No visits this month.");
  if (s.queue.length) {
    w.para(`Queue outside the gate (not charged): ${s.queue.length} visits, ${hoursText(s.queue.reduce((n, r) => n + r.hours, 0))}.`);
    w.table(
      [
        { title: "TRUCK", width: W * 0.12, bold: true },
        { title: "QUEUE", width: W * 0.34 },
        { title: "ARRIVED", width: W * 0.2 },
        { title: "LEFT", width: W * 0.2 },
        { title: "IN QUEUE", width: W * 0.14, align: "right" },
      ],
      s.queue.map((r) => ({ cells: [r.plate, siteName(r.site), fmt(r.arrived_at), r.ongoing ? "still there" : fmt(r.left_at), hoursText(r.hours)] })),
    );
  }
  return w.doc.save();
}
