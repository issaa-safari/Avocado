"use client";
import Link from "next/link";
import { useState, useTransition } from "react";
import { formatDate } from "@/lib/dates";
import { jobDetail, type JobItem } from "./actions";

export type JobLine = {
  key: string; job_file: string | null; client: string | null; payer: string | null; so_status: string | null; so_billed: number | null;
  first_date: string | null; last_date: string | null; truck_days: number; trips: number; moved_no_note: number; days_no_file: number;
  notes: number; notes_cancelled: number; notes_billed: number; notes_ready: number; notes_to_check: number; notes_no_line: number;
  invoices: string | null; state: "to_match" | "ready" | "invoiced" | "open";
};

const STATE: Record<JobLine["state"], [string, string]> = {
  to_match: ["To match", "bg-amber-100 text-amber-900"],
  ready: ["Ready to bill", "bg-green-100 text-green-800"],
  invoiced: ["Invoiced", "bg-slate-200 text-slate-700"],
  open: ["Open", "bg-sky-100 text-sky-800"],
};
const LEVEL: Record<string, string> = { sure: "SURE", suggested: "SUGGESTED", check: "CHECK", no_allocation: "NO LINE", cancelled: "CANCELLED" };
const WHY: Record<string, string> = {
  covered: "covered by earlier note", not_moved: "didn't move", may_come: "note may still come", no_gps: "no GPS, no note",
  moved_no_note: "moved, no note",
};
const STEP: Record<JobItem["kind"], string> = { unit: "Allocation", note: "Delivery note", trip: "Ethos trip", invoice: "Invoice" };

function title(j: JobLine) {
  if (j.job_file) return j.job_file;
  return j.key === "none:-" ? "No Job File in Ethos" : "No Job File yet";
}

export function JobList({ rows, from, to }: { rows: JobLine[]; from: string; to: string }) {
  if (!rows.length) return <p className="mt-3 rounded-lg bg-slate-50 px-3 py-4 text-center text-sm text-slate-600">Nothing here ✓</p>;
  return (
    <ul className="mt-3 grid gap-2" data-testid="job-lines">
      {rows.map((j) => <JobCard key={j.key} j={j} from={from} to={to} />)}
    </ul>
  );
}

function JobCard({ j, from, to }: { j: JobLine; from: string; to: string }) {
  const [items, setItems] = useState<JobItem[] | null>(null);
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [label, tone] = STATE[j.state];
  const active = j.notes - j.notes_cancelled;
  const toggle = () => {
    setOpen((o) => !o);
    if (!items) start(async () => { const r = await jobDetail(j.key, from, to); if (r.error) setErr(r.error); setItems(r.rows ?? []); });
  };
  const why = [
    j.notes_to_check && `${j.notes_to_check} note${j.notes_to_check > 1 ? "s" : ""} to check`,
    j.notes_no_line && `${j.notes_no_line} note${j.notes_no_line > 1 ? "s" : ""} with no allocation line`,
    j.moved_no_note && `${j.moved_no_note} truck-day${j.moved_no_note > 1 ? "s" : ""} moved with no note`,
  ].filter(Boolean);
  return (
    <li className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm" data-job={j.key} data-state={j.state}>
      <button type="button" className="block w-full text-left" onClick={toggle} aria-expanded={open}>
        <div className="flex items-start justify-between gap-2">
          <p className="min-w-0 font-semibold">
            <span className="break-all font-mono text-sm">{title(j)}</span>
            <span className="block break-words text-sm font-normal">{j.client ?? "owner not known"}</span>
          </p>
          <span className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-bold ${tone}`}>{label}</span>
        </div>
        <p className="mt-1 text-xs text-slate-500">
          {j.first_date ? formatDate(j.first_date) : ""}{j.last_date && j.last_date !== j.first_date ? ` – ${formatDate(j.last_date)}` : ""}
          {j.payer && j.payer !== j.client ? ` · payer ${j.payer}` : ""}{j.so_status ? ` · ${j.so_status}` : ""}
        </p>
        <dl className="mt-2 grid grid-cols-4 gap-1 text-center text-xs" aria-label="Job steps">
          <div className="rounded bg-slate-50 p-1"><dt className="text-slate-500">Truck-days</dt><dd className="text-base font-bold">{j.truck_days}</dd></div>
          <div className="rounded bg-slate-50 p-1"><dt className="text-slate-500">Trips</dt><dd className="text-base font-bold">{j.trips}</dd></div>
          <div className="rounded bg-slate-50 p-1"><dt className="text-slate-500">Notes</dt><dd className="text-base font-bold">{active}</dd></div>
          <div className="rounded bg-slate-50 p-1"><dt className="text-slate-500">Billed</dt><dd className="text-base font-bold">{j.notes_billed}</dd></div>
        </dl>
        {why.length > 0 && <p className="mt-1 rounded bg-amber-50 px-2 py-1 text-sm text-amber-900">⚠ {why.join(" · ")}</p>}
        {j.state === "ready" && <p className="mt-1 rounded bg-green-50 px-2 py-1 text-sm text-green-800">{j.notes_ready} note{j.notes_ready > 1 ? "s" : ""} ready to bill</p>}
        {j.days_no_file > 0 && j.job_file && <p className="mt-1 text-xs text-slate-500">{j.days_no_file} truck-day{j.days_no_file > 1 ? "s" : ""} without the Job File on the allocation (added when job control confirms)</p>}
        {j.invoices && <p className="mt-1 break-words text-xs text-slate-500">Invoices: {j.invoices}</p>}
        <span className="mt-1 block text-xs font-semibold text-brand-700">{open ? "Hide details ▲" : "Show allocation, trips, notes, invoices ▼"}</span>
      </button>
      {open && (
        <div className="mt-2 border-t border-slate-100 pt-2">
          {pending && !items && <p className="text-sm text-slate-500">Loading…</p>}
          {err && <p role="alert" className="text-sm text-red-700">{err}</p>}
          {items && items.length === 0 && <p className="text-sm text-slate-500">No items in these dates.</p>}
          {items && items.length > 0 && (
            <ol className="grid gap-1">
              {items.map((i, n) => (
                <li key={n} className="rounded border border-slate-100 px-2 py-1 text-sm" data-kind={i.kind}>
                  <div className="flex items-start justify-between gap-2">
                    <span className="min-w-0 break-words">
                      <span className="text-xs font-semibold text-slate-500">{STEP[i.kind]}</span>{" "}
                      {i.d ? formatDate(i.d) : ""}{i.plate ? ` · ${i.plate}` : ""}
                      <span className="block break-all font-mono text-xs">{i.kind === "unit" ? "" : i.name}</span>
                      {i.kind === "unit" && <span className="block text-xs">{i.name}{i.trips ? ` · ${i.trips} trip${i.trips > 1 ? "s" : ""}` : ""}</span>}
                    </span>
                    <span className="shrink-0 text-right text-xs">
                      {i.kind === "unit" && (i.level ? LEVEL[i.level] : <span className={i.why === "moved_no_note" ? "font-semibold text-red-700" : "text-slate-500"}>{WHY[i.why ?? ""] ?? ""}</span>)}
                      {i.kind === "note" && (
                        <>
                          <span className={i.to_check || i.no_line ? "font-semibold text-amber-800" : ""}>{i.cancelled ? "CANCELLED" : LEVEL[i.level ?? ""] ?? "not matched"}</span>
                          {i.billed && <span className="block text-slate-500">billed</span>}
                          {i.ready && !i.billed && <span className="block text-green-700">ready</span>}
                        </>
                      )}
                      {(i.kind === "trip" || i.kind === "invoice") && <span className="text-slate-500">{i.status}</span>}
                    </span>
                  </div>
                  {i.info && <p className="break-words text-xs text-slate-500">{i.info}</p>}
                </li>
              ))}
            </ol>
          )}
          {j.state === "to_match" && (
            <Link href={`/jobs/match?${new URLSearchParams({ from, to, tab: j.notes_to_check ? "check" : "moved" })}`} className="mt-2 inline-block text-sm text-brand-700 underline">
              Match these in Match Ethos →
            </Link>
          )}
        </div>
      )}
    </li>
  );
}
