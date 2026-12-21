"use client";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { JobFileInfo, JobFileState } from "@/lib/allocation";
import { jobFileFind, lineNoteOptions, setJobFile, setJobFileState, setNotePick, type NoteOption } from "./actions";

type Props = {
  lineId: string;
  value: string | null;
  state?: JobFileState | null;
  plate: string;
  canEdit: boolean;
  othersOnJob: number;
  othersHaveFile: boolean;
  /** the job's cargo owner: its open files are shown first */
  clientId?: string | null;
  clientName?: string;
};

const STATE_TEXT: Record<JobFileState, string> = {
  none_yet: "No Job File yet · Payer: Finance to confirm",
  not_sure: "Not sure which Job File",
};

/** The Job File (Ethos Sales Order) of one allocated truck: shows it, and lets dispatchers pick one. */
export function JobFilePicker({ lineId, value, state, plate, canEdit, othersOnJob, othersHaveFile, clientId, clientName }: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [allOwners, setAllOwners] = useState(!clientId);
  const [hits, setHits] = useState<JobFileInfo[]>([]);
  const [whole, setWhole] = useState(othersOnJob > 0 && !othersHaveFile);
  const [error, setError] = useState<string | null>(null);
  const [saving, start] = useTransition();
  const [searching, setSearching] = useState(false);
  const owner = allOwners ? null : (clientId ?? null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    const t = setTimeout(async () => {
      setSearching(true);
      try {
        const r = await jobFileFind(q, owner);
        if (!live) return;
        setHits(r.items);
        setError(r.ok ? null : (r.error ?? "Search failed."));
      } catch {
        if (live) setError("No network: could not search.");
      } finally {
        if (live) setSearching(false);
      }
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, open, owner]);

  const done = (r: { ok: boolean; error?: string }, fallback: string) => {
    if (!r.ok) setError(r.error ?? fallback);
    else {
      setOpen(false);
      router.refresh();
    }
  };
  const choose = (file: string | null) =>
    start(async () => {
      setError(null);
      done(await setJobFile(lineId, file, whole), "Could not set the Job File.");
    });
  const chooseState = (s: JobFileState | null) =>
    start(async () => {
      setError(null);
      done(await setJobFileState(lineId, s, whole), "Could not save.");
    });
  const payers = new Set(hits.map((h) => h.payer ?? ""));

  return (
    <div className="mt-1 text-xs" data-testid={`job-file-${plate}`}>
      {value ? (
        <span className="rounded bg-brand-50 px-1.5 py-0.5 font-mono font-semibold text-brand-900">{value}</span>
      ) : (
        <span className="rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-900">{state ? STATE_TEXT[state] : "No Job File"}</span>
      )}
      {canEdit && !open && (
        <button type="button" className="ml-2 font-semibold text-brand-700 underline" onClick={() => setOpen(true)}>
          {value ? "Change Job File" : "Add Job File"}
        </button>
      )}
      {value && <NotesPanel lineId={lineId} plate={plate} canEdit={canEdit} />}
      {open && (
        <div className="mt-2 rounded-lg border border-slate-300 bg-white p-2 text-sm shadow-sm" role="dialog" aria-label={`Job File for ${plate}`}>
          <label className="label" htmlFor={`jf-${lineId}`}>
            {owner ? `Search ${clientName ?? "the owner"}'s open Job Files` : "Search owner, Job File, BL, container, description"}
          </label>
          <input
            id={`jf-${lineId}`}
            className="input py-2"
            autoFocus
            value={q}
            placeholder="e.g. 00255, Bamburi, MSKU…"
            onChange={(e) => setQ(e.target.value)}
          />
          {clientId && (
            <label className="mt-1 flex items-center gap-2 text-xs text-slate-600">
              <input type="checkbox" checked={allOwners} onChange={(e) => setAllOwners(e.target.checked)} />
              Search every owner&apos;s files (the database refuses another owner&apos;s file)
            </label>
          )}
          {othersOnJob > 0 && (
            <label className="mt-2 flex items-center gap-2 text-xs">
              <input type="checkbox" checked={whole} onChange={(e) => setWhole(e.target.checked)} />
              Also for the other {othersOnJob} truck{othersOnJob === 1 ? "" : "s"} on this job
            </label>
          )}
          <ul className="mt-2 max-h-64 divide-y divide-slate-100 overflow-auto rounded border border-slate-200">
            {hits.map((h) => (
              <li key={h.name}>
                <button type="button" disabled={saving} className="w-full p-2 text-left hover:bg-brand-50" onClick={() => choose(h.name)}>
                  <span className="font-mono text-xs font-semibold">{h.name}</span>
                  {h.used_days > 0 && <span className="ml-1 text-xs text-green-800">· used recently</span>}
                  <span className="block text-xs text-slate-700">
                    {h.owner_names ?? h.consignee ?? "Owner not linked"}
                    {(payers.size > 1 || !owner) && h.payer ? ` · Payer ${h.payer}` : ""}
                  </span>
                  <span className="block text-xs text-slate-500">
                    {[h.bl_number ? `BL ${h.bl_number}` : null, h.containers, h.job_location].filter(Boolean).join(" · ")}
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
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" disabled={saving} className="btn-secondary min-h-9 py-1 text-xs" onClick={() => chooseState("none_yet")}>
              No Job File yet
            </button>
            <button type="button" disabled={saving} className="btn-secondary min-h-9 py-1 text-xs" onClick={() => chooseState("not_sure")}>
              Not sure which file
            </button>
            {value && (
              <button type="button" disabled={saving} className="btn-secondary min-h-9 py-1 text-xs text-red-700" onClick={() => choose(null)}>
                Remove Job File
              </button>
            )}
            <button type="button" className="min-h-9 px-2 text-xs text-slate-600" onClick={() => setOpen(false)}>
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Delivery notes and trips on the truck's Job File (optional; often added later). */
function NotesPanel({ lineId, plate, canEdit }: { lineId: string; plate: string; canEdit: boolean }) {
  const [items, setItems] = useState<NoteOption[] | null>(null);
  const [all, setAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();

  const load = (showAll: boolean) =>
    start(async () => {
      try {
        const r = await lineNoteOptions(lineId, showAll);
        setItems(r.items);
        setError(r.ok ? null : "Could not load the notes.");
      } catch {
        setError("No network: could not load the notes.");
      }
    });
  const pick = (n: NoteOption) =>
    start(async () => {
      const r = await setNotePick(lineId, n.kind, n.name, !n.picked);
      if (!r.ok) setError(r.error ?? "Could not save.");
      else {
        const x = await lineNoteOptions(lineId, all);
        setItems(x.items);
        setError(null);
      }
    });

  const picked = items?.filter((n) => n.picked).length ?? 0;
  return (
    <details
      className="mt-1"
      onToggle={(e) => {
        if ((e.target as HTMLDetailsElement).open && !items) load(all);
      }}
    >
      <summary className="cursor-pointer font-semibold text-brand-700">Notes &amp; trips{picked ? ` (${picked} picked)` : ""} · optional</summary>
      <div className="mt-1 rounded border border-slate-200 bg-white p-2">
        {!items && busy && <p className="text-slate-500">Loading…</p>}
        {items && !items.length && <p className="text-slate-500">No notes or trips on this Job File{all ? "" : " to pick"} yet.</p>}
        {items && items.length > 0 && (
          <ul className="divide-y divide-slate-100" aria-label={`Notes and trips for ${plate}`}>
            {items.map((n) => (
              <li key={`${n.kind}-${n.name}`} className="flex items-start justify-between gap-2 py-1.5">
                <span>
                  <span className="font-mono font-semibold">{n.name}</span>
                  <span className="block text-slate-600">
                    {[n.kind === "trip" ? "Trip" : "Note", n.plate, n.day ? `${n.day.slice(8, 10)}/${n.day.slice(5, 7)}` : null, n.slip ? `slip ${n.slip}` : null, n.status]
                      .filter(Boolean)
                      .join(" · ")}
                    {n.this_truck ? " · this truck" : ""}
                  </span>
                  {n.hidden_reason && <span className="block text-amber-800">Hidden: {n.hidden_reason}</span>}
                </span>
                {canEdit && (n.picked || !n.hidden_reason) && (
                  <button type="button" disabled={busy} className="btn-secondary min-h-9 shrink-0 py-1 text-xs" onClick={() => pick(n)}>
                    {n.picked ? "Unpick" : "Pick"}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        <label className="mt-2 flex items-center gap-2 text-slate-600">
          <input
            type="checkbox"
            checked={all}
            onChange={(e) => {
              setAll(e.target.checked);
              load(e.target.checked);
            }}
          />
          Show all (cancelled, finished and already linked, with the reason)
        </label>
        {error && <p className="mt-1 text-red-700">{error}</p>}
      </div>
    </details>
  );
}
