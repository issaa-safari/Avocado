// Report data shapes and the WhatsApp text. Shared by the PDF builder, the
// server action and the tests. No server-only imports here.
import { formatDate, formatDateTime } from "./dates";
import { shiftName, summaryText, type UnitType } from "./shift";

export type ReportKind = "allocation" | "shift";

type Common = {
  date: string; // yyyy-mm-dd
  base: { id: string; name: string };
  generatedAt: string; // ISO timestamp
  generatedBy: string;
};

export type AllocationReport = Common & {
  kind: "allocation";
  /** A shift's allocation ("2nd"); missing = the whole day's. */
  shift?: string | null;
  jobs: {
    client: string | null;
    jobType: string | null;
    status: string | null;
    vessel: string | null;
    cargo: string | null;
    from: string | null;
    to: string | null;
    note: string | null;
    /** status: the truck's own, when it isn't the job's (e.g. Arrived while the job is On Way) */
    trucks: { plate: string; trailer: string | null; driver: string | null; remarks: string | null; status?: string | null; atClient?: string | null }[];
  }[];
  /** Active trucks of the base that are on no allocation that day. */
  notAllocated: string[];
  /** Stage 2B: trucks that left on an earlier day and are not back. */
  stillOut?: ProgressLine[];
};

/** Stage 2B: a truck's step and its time at the client ("Queue 2 h · Inside 5 h (GPS)"). */
export type ProgressLine = { plate: string; client: string | null; step: string; atClient: string | null; from: string | null };

export type TripLineRow = {
  trips: number;
  units: number | null;
  unitType: UnitType | null;
  dn: string | null;
  container: string | null;
  weight: number | null;
  remarks: string | null;
  /** still on the road: counts 0 here (it counts in the shift it arrives) */
  onRoad?: boolean;
};

export type ShiftTruckRow = { plate: string; driver: string | null; lines: TripLineRow[] };

export type ShiftReport = Common & {
  kind: "shift";
  shift: string;
  groups: { title: string; route: string | null; jobType: string | null; trucks: ShiftTruckRow[] }[];
  /** Trucks reported this shift that weren't on the allocation (rule 9). */
  others: ShiftTruckRow[];
  /** Stage 2B: delivery trucks' steps and time at the client, and trucks still out (from = their day). */
  progress?: ProgressLine[];
};

export type Report = AllocationReport | ShiftReport;

// ---- totals ---------------------------------------------------------------------

export function allocationTotals(r: AllocationReport) {
  return { jobs: r.jobs.length, trucks: r.jobs.reduce((s, j) => s + j.trucks.length, 0), notAllocated: r.notAllocated.length };
}

export function truckTotals(lines: TripLineRow[]) {
  let trips = 0;
  let units = 0;
  let weight = 0;
  for (const l of lines) {
    trips += l.trips;
    units += l.units ?? 0;
    weight += l.weight ?? 0;
  }
  return { trips, units, weight, unitType: lines.find((l) => l.unitType)?.unitType ?? null };
}

export function shiftTotals(r: ShiftReport) {
  const allocated = r.groups.flatMap((g) => g.trucks);
  const all = [...allocated, ...r.others];
  const t = { trips: 0, containers: 0, coils: 0, bags: 0, weight: 0 };
  for (const truck of all)
    for (const l of truck.lines) {
      t.trips += l.trips;
      t.weight += l.weight ?? 0;
      if (l.unitType === "containers") t.containers += l.units ?? l.trips;
      if (l.unitType === "coils") t.coils += l.units ?? 0;
      if (l.unitType === "bags") t.bags += l.units ?? 0;
    }
  return {
    ...t,
    weight: Math.round(t.weight * 1000) / 1000,
    allocated: allocated.length,
    reported: allocated.filter((x) => x.lines.length).length,
    notReported: allocated.filter((x) => !x.lines.length).map((x) => x.plate),
    others: r.others.length,
  };
}

// ---- naming -----------------------------------------------------------------------

/** "Sun 06/12/2026" */
export function dayLabel(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" });
  return `${wd} ${formatDate(iso)}`;
}

export function reportTitle(r: Report): string {
  return r.kind === "allocation"
    ? `${r.base.name} ${r.shift ? `${r.shift} shift ` : ""}allocation ${formatDate(r.date)}`
    : `${r.base.name} ${shiftName(r.shift).toLowerCase()} report ${formatDate(r.date)}`;
}

/** "AutoTrucks-Mombasa-allocation-2026-12-06.pdf" */
export function reportFileName(r: Report): string {
  const what = r.kind === "allocation" ? (r.shift ? `${r.shift}-shift-allocation` : "allocation") : (r.shift === "Day" ? "whole-day" : `${r.shift}-shift`);
  const parts = ["AutoTrucks", r.base.name, what, r.date];
  return parts.join("-").replace(/[^A-Za-z0-9-]+/g, "") + ".pdf";
}

// ---- WhatsApp text ------------------------------------------------------------------
// WhatsApp: *bold*, _italic_. Keep lines short for phone screens.

const route = (from: string | null, to: string | null) => (from || to ? `${from ?? "?"} → ${to ?? "?"}` : null);
const join = (parts: (string | null | undefined | false)[], sep = " · ") => parts.filter(Boolean).join(sep);

export function allocationText(r: AllocationReport, link?: string): string {
  const out: string[] = [
    `*AUTO TRUCKS – ${r.base.name.toUpperCase()} ALLOCATION*`,
    `*${dayLabel(r.date)}${r.shift ? ` · ${r.shift} shift` : ""}*`,
  ];
  r.jobs.forEach((j, i) => {
    out.push("");
    out.push(`*${i + 1}. ${j.client ?? j.jobType ?? "Job"}*`);
    const info = join([j.client ? j.jobType : null, j.vessel, j.cargo, j.status && j.status !== "Allocated" ? j.status : null]);
    if (info) out.push(info);
    const rt = route(j.from, j.to);
    if (rt) out.push(rt);
    if (j.note) out.push(`_${j.note}_`);
    for (const t of j.trucks) {
      const truck = join([t.plate, t.trailer], " / ");
      out.push(`• ${truck}${t.driver ? ` – ${t.driver}` : ""}${t.status ? ` · *${t.status}*` : ""}${t.atClient ? ` · ${t.atClient}` : ""}${t.remarks ? ` (${t.remarks})` : ""}`);
    }
    if (!j.trucks.length) out.push("• _no trucks_");
  });
  const tot = allocationTotals(r);
  out.push("", `*Total: ${tot.jobs} job${tot.jobs === 1 ? "" : "s"} · ${tot.trucks} truck${tot.trucks === 1 ? "" : "s"}*`);
  if (r.notAllocated.length) out.push(`Not allocated (${r.notAllocated.length}): ${r.notAllocated.join(", ")}`);
  if (r.stillOut?.length) {
    out.push("", `*Still out from earlier days (${r.stillOut.length})*`);
    for (const p of r.stillOut) out.push(progressLine(p));
  }
  if (link) out.push("", `PDF: ${link}`);
  return out.join("\n");
}

function truckLine(t: ShiftTruckRow): string {
  if (!t.lines.length) return `• ${t.plate} – _not reported_`;
  const tot = truckTotals(t.lines);
  const refs = join(
    [
      ...t.lines.map((l) => l.dn).filter(Boolean).map((d) => `GP ${d}`),
      ...t.lines.map((l) => l.container).filter(Boolean),
    ] as string[],
    ", ",
  );
  const remarks = join(t.lines.map((l) => l.remarks), "; ");
  if (t.lines.every((l) => l.onRoad)) return `• ${t.plate} – on the road${refs ? ` (${refs})` : ""}${remarks ? ` _${remarks}_` : ""}`;
  return `• ${t.plate} – ${summaryText(tot.trips, tot.units || null, tot.unitType)}${refs ? ` (${refs})` : ""}${remarks ? ` _${remarks}_` : ""}`;
}

export function shiftText(r: ShiftReport, link?: string): string {
  const out: string[] = [`*AUTO TRUCKS – ${r.base.name.toUpperCase()} SHIFT REPORT*`, `*${dayLabel(r.date)} · ${shiftName(r.shift)}*`];
  for (const g of r.groups) {
    out.push("", `*${g.title}*${g.route ? ` (${g.route})` : ""}`);
    for (const t of g.trucks) out.push(truckLine(t));
  }
  if (r.others.length) {
    out.push("", "*Not on allocation*");
    for (const t of r.others) out.push(truckLine(t));
  }
  const tot = shiftTotals(r);
  const extra = join([
    tot.containers ? `${tot.containers} containers` : null,
    tot.coils ? `${tot.coils} coils` : null,
    tot.bags ? `${tot.bags} bags` : null,
    tot.weight ? `${tot.weight} t` : null,
  ]);
  out.push(
    "",
    `*Total: ${tot.trips} trip${tot.trips === 1 ? "" : "s"}*${extra ? ` · ${extra}` : ""}`,
    `Reported ${tot.reported} of ${tot.allocated} allocated truck${tot.allocated === 1 ? "" : "s"}`,
  );
  if (tot.notReported.length) out.push(`Not reported (${tot.notReported.length}): ${tot.notReported.join(", ")}`);
  const out2 = (r.progress ?? []).filter((p) => p.from);
  const here = (r.progress ?? []).filter((p) => !p.from);
  if (here.length) {
    out.push("", "*Delivery trucks*");
    for (const p of here) out.push(progressLine(p));
  }
  if (out2.length) {
    out.push("", `*Still out from earlier days (${out2.length})*`);
    for (const p of out2) out.push(progressLine(p));
  }
  if (link) out.push("", `PDF: ${link}`);
  return out.join("\n");
}

/** "• KDX563R – KTDA · Arrived · Queue 2 h · Inside 5 h (GPS) · from 20/12" */
export function progressLine(p: ProgressLine): string {
  return `• ${p.plate}${p.client ? ` – ${p.client}` : ""} · ${p.step}${p.atClient ? ` · ${p.atClient}` : ""}${p.from ? ` · from ${formatDate(p.from).slice(0, 5)}` : ""}`;
}

export function reportText(r: Report, link?: string): string {
  return r.kind === "allocation" ? allocationText(r, link) : shiftText(r, link);
}

export function generatedLine(r: Report): string {
  return `Generated ${formatDateTime(r.generatedAt)} by ${r.generatedBy}`;
}
