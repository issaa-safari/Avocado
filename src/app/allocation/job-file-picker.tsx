"use client";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { searchJobFiles, setJobFile, type JobFileHit } from "./actions";

/** The Job File (Ethos Sales Order) of one allocated truck: shows it, and lets dispatchers pick one. */
export function JobFilePicker({ lineId, value, plate, canEdit, othersOnJob, othersHaveFile }: { lineId: string; value: string | null; plate: string; canEdit: boolean; othersOnJob: number; othersHaveFile: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<JobFileHit[]>([]);
  const [whole, setWhole] = useState(othersOnJob > 0 && !othersHaveFile);
  const [error, setError] = useState<string | null>(null);
  const [saving, start] = useTransition();
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    if (!open) return;
    let live = true;
    const t = setTimeout(async () => {
      setSearching(true);
      const r = await searchJobFiles(q);
      if (!live) return;
      setSearching(false);
      setHits(r.items);
      setError(r.ok ? null : (r.error ?? "Search failed."));
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, open]);

  const choose = (file: string | null) =>
    start(async () => {
      setError(null);
      const r = await setJobFile(lineId, file, whole);
      if (!r.ok) setError(r.error ?? "Could not set the Job File.");
      else {
        setOpen(false);
        router.refresh();
      }
    });

  return (
    <div className="mt-1 text-xs" data-testid={`job-file-${plate}`}>
      {value ? (
        <span className="rounded bg-brand-50 px-1.5 py-0.5 font-mono font-semibold text-brand-900">{value}</span>
      ) : (
        <span className="rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-900">No job file yet</span>
      )}
      {canEdit && !open && (
        <button type="button" className="ml-2 font-semibold text-brand-700 underline" onClick={() => setOpen(true)}>
          {value ? "Change Job File" : "Add Job File"}
        </button>
      )}
      {open && (
        <div className="mt-2 rounded-lg border border-slate-300 bg-white p-2 text-sm shadow-sm" role="dialog" aria-label={`Job File for ${plate}`}>
          <label className="label" htmlFor={`jf-${lineId}`}>
            Search Job File number, consignee or BL
          </label>
          <input
            id={`jf-${lineId}`}
            className="input py-2"
            autoFocus
            value={q}
            placeholder="e.g. 00255, Bamburi, MEDU…"
            onChange={(e) => setQ(e.target.value)}
          />
          {othersOnJob > 0 && (
            <label className="mt-2 flex items-center gap-2 text-xs">
              <input type="checkbox" checked={whole} onChange={(e) => setWhole(e.target.checked)} />
              Also set it for the other {othersOnJob} truck{othersOnJob === 1 ? "" : "s"} on this job
            </label>
          )}
          <ul className="mt-2 max-h-64 divide-y divide-slate-100 overflow-auto rounded border border-slate-200">
            {hits.map((h) => (
              <li key={h.name}>
                <button type="button" disabled={saving} className="w-full p-2 text-left hover:bg-brand-50" onClick={() => choose(h.name)}>
                  <span className="font-mono text-xs font-semibold">{h.name}</span>
                  <span className="block text-xs text-slate-600">
                    {[h.customer_name, h.consignee, h.bl_number ? `BL ${h.bl_number}` : null, h.job_location].filter(Boolean).join(" · ")}
                  </span>
                </button>
              </li>
            ))}
            {!hits.length && <li className="p-2 text-xs text-slate-500">{searching ? "Searching…" : "No open Job File matches."}</li>}
          </ul>
          {error && (
            <p role="alert" className="mt-2 text-xs text-red-700">
              {error}
            </p>
          )}
          <div className="mt-2 flex gap-2">
            <button type="button" className="btn-secondary min-h-9 py-1 text-xs" onClick={() => setOpen(false)}>
              Close
            </button>
            {value && (
              <button type="button" disabled={saving} className="btn-secondary min-h-9 py-1 text-xs text-red-700" onClick={() => choose(null)}>
                Remove Job File
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
