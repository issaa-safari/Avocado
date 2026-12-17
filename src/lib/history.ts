// History search: filters, columns and CSV. Shared by the page, the export and the tests.
import { addDays, formatDate, formatDateTime } from "./dates";
import { nilReasonLabel, reasonLabel } from "./allocation-changes";

export type HistoryKind = "trips" | "allocations";

export type HistoryFilters = {
  kind: HistoryKind;
  from: string;
  to: string;
  base: string | null;
  truck: string;
  driver: string;
  client: string;
  /** DN / gate pass, container or remarks */
  q: string;
};

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const str = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 80) : "");

/** Longest period one search or export may cover. */
export const MAX_DAYS = 366;

export function parseFilters(sp: Record<string, string | string[] | undefined>, today: string): HistoryFilters {
  let to = typeof sp.to === "string" && ISO.test(sp.to) ? sp.to : today;
  let from = typeof sp.from === "string" && ISO.test(sp.from) ? sp.from : addDays(to, -6);
  if (from > to) [from, to] = [to, from];
  if (addDays(from, MAX_DAYS - 1) < to) from = addDays(to, -(MAX_DAYS - 1));
  return {
    kind: sp.kind === "allocations" ? "allocations" : "trips",
    from,
    to,
    base: str(sp.base) || null,
    truck: str(sp.truck).toUpperCase().replace(/\s+/g, ""),
    driver: str(sp.driver),
    client: str(sp.client),
    q: str(sp.q),
  };
}

export function filtersToQuery(f: HistoryFilters, extra: Record<string, string> = {}): string {
  const q = new URLSearchParams();
  q.set("kind", f.kind);
  q.set("from", f.from);
  q.set("to", f.to);
  for (const k of ["base", "truck", "driver", "client", "q"] as const) if (f[k]) q.set(k, f[k] as string);
  for (const [k, v] of Object.entries(extra)) q.set(k, v);
  return q.toString();
}

/** Escape % and _ for ilike, and characters that PostgREST's or() syntax uses. */
export function likeTerm(s: string): string {
  return `%${s.replace(/[\\%_]/g, (c) => `\\${c}`).replace(/[,()"]/g, " ")}%`;
}

export type Cell = string | number | boolean | null;
export type Column = { key: string; label: string; type?: "date" | "datetime" | "number" | "bool"; width?: number };

export const TRIP_COLUMNS: Column[] = [
  { key: "date", label: "Date", type: "date", width: 11 },
  { key: "shift", label: "Shift", width: 7 },
  { key: "base", label: "Base", width: 10 },
  { key: "truck", label: "Truck", width: 10 },
  { key: "driver", label: "Driver", width: 20 },
  { key: "trailer", label: "Trailer", width: 10 },
  { key: "client", label: "Client", width: 16 },
  { key: "vessel", label: "Vessel", width: 14 },
  { key: "from_place", label: "From", width: 14 },
  { key: "to_place", label: "To", width: 14 },
  { key: "trips", label: "Trips", type: "number", width: 6 },
  { key: "units", label: "Units", type: "number", width: 7 },
  { key: "unit_type", label: "Unit type", width: 10 },
  { key: "container_no", label: "Container", width: 14 },
  { key: "dn_or_gate_pass", label: "DN / Gate pass", width: 14 },
  { key: "weight_t", label: "Tonnes", type: "number", width: 8 },
  { key: "remarks", label: "Remarks", width: 24 },
  { key: "nil_reason", label: "NIL reason", width: 14 },
  { key: "on_road", label: "On the road", type: "bool", width: 8 },
  { key: "road_trips", label: "Trips on the road", type: "number", width: 8 },
  { key: "started_date", label: "Left on", type: "date", width: 11 },
  { key: "started_shift", label: "Left in shift", width: 7 },
  { key: "arrived_at", label: "Arrived at", type: "datetime", width: 16 },
  { key: "on_allocation", label: "On allocation", type: "bool", width: 8 },
  { key: "entered_by", label: "Entered by", width: 18 },
  { key: "created_at", label: "Entered at", type: "datetime", width: 16 },
];

export const ALLOCATION_COLUMNS: Column[] = [
  { key: "date", label: "Date", type: "date", width: 11 },
  { key: "base", label: "Base", width: 10 },
  { key: "slot", label: "Allocation", width: 11 },
  { key: "truck", label: "Truck", width: 10 },
  { key: "driver", label: "Driver", width: 20 },
  { key: "trailer", label: "Trailer", width: 10 },
  { key: "job_type", label: "Job type", width: 16 },
  { key: "client", label: "Client", width: 16 },
  { key: "vessel", label: "Vessel", width: 14 },
  { key: "cargo", label: "Cargo", width: 12 },
  { key: "from_place", label: "From", width: 14 },
  { key: "to_place", label: "To", width: 14 },
  { key: "job_status", label: "Job status", width: 12 },
  { key: "truck_status", label: "Truck status", width: 12 },
  { key: "plan", label: "Plan", width: 9 },
  { key: "replaced_at", label: "Replaced at", type: "datetime", width: 16 },
  { key: "change_reason", label: "Why changed", width: 16 },
  { key: "remarks", label: "Remarks", width: 24 },
  { key: "note", label: "Job note", width: 24 },
  { key: "entered_by", label: "Entered by", width: 18 },
  { key: "created_at", label: "Entered at", type: "datetime", width: 16 },
];

export const columnsFor = (k: HistoryKind) => (k === "trips" ? TRIP_COLUMNS : ALLOCATION_COLUMNS);

/** A cell as text for the screen and the CSV: dates dd/mm/yyyy, booleans Yes/No. */
export function cellText(c: Column, v: Cell | undefined): string {
  if (v == null || v === "") return "";
  switch (c.type) {
    case "date":
      return formatDate(String(v));
    case "datetime":
      return formatDateTime(String(v));
    case "bool":
      return v ? "Yes" : "No";
    case "number":
      return String(Number(v));
    default:
      if (c.key === "plan") return v === "replaced" ? "Replaced" : "Active";
      if (c.key === "nil_reason") return nilReasonLabel(String(v)) || String(v);
      if (c.key === "change_reason") return reasonLabel(String(v)) || String(v);
      if (c.key === "slot") return v === "day" ? "Whole day" : `${v} shift`;
      return String(v);
  }
}

/**
 * Spreadsheet apps run cells starting with = + - @ (and tab / CR) as formulas.
 * Text cells that start like that get a leading apostrophe. Numbers are left alone.
 */
export function guardFormula(s: string): string {
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

function csvField(s: string): string {
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** CSV with a UTF-8 byte order mark so Excel opens names like "Kahawa Sukari" and "→" correctly. */
export function toCsv(cols: Column[], rows: Record<string, Cell>[]): string {
  const lines = [cols.map((c) => csvField(c.label)).join(",")];
  for (const r of rows) {
    lines.push(
      cols
        .map((c) => {
          const t = cellText(c, r[c.key]);
          return csvField(c.type === "number" ? t : guardFormula(t));
        })
        .join(","),
    );
  }
  return "﻿" + lines.join("\r\n") + "\r\n";
}

export function exportFileName(f: HistoryFilters, ext: "csv" | "xlsx"): string {
  return `AutoTrucks-${f.kind}-${f.from}-to-${f.to}.${ext}`;
}
