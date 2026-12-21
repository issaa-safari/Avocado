"use client";
import { useState, useTransition } from "react";
import { formatDate } from "@/lib/dates";
import { confirmLink, lineOptions, rejectLink, resetLink, runNow, type LineOption, type MatchState } from "./actions";

export type LinkRow = {
  id: string; kind: "note" | "trip"; ethos_name: string; rec_date: string; plate: string | null; base_id: string | null;
  level: string; method: string | null; reason: string | null; gps: string | null; cancelled: boolean;
  state: "auto" | "confirmed" | "rejected"; decided_by_name: string | null; decided_at: string | null; decision_note: string | null;
  ready: boolean; note_file: string | null; suggest_file: string | null; slips: string | null; ethos_client: string | null; ethos_status: string | null;
  line_id: string | null; unit_date: string | null; line_file: string | null; line_client: string | null; route: string | null;
  job_type: string | null; shunting: boolean;
};
export type DayRow = {
  truck_id: string; plate: string; date: string; job_id: string; line_id: string; base_id: string | null; job_type: string | null;
  shunting: boolean; client: string | null; route: string; job_files: string | null; level: string | null; notes: string | null;
  why: string | null; km: number | null;
};

const LEVEL: Record<string, [string, string]> = {
  sure: ["SURE", "bg-green-100 text-green-800"],
  suggested: ["SUGGESTED", "bg-sky-100 text-sky-800"],
  check: ["CHECK", "bg-amber-100 text-amber-900"],
  no_allocation: ["NO LINE", "bg-slate-100 text-slate-700"],
  cancelled: ["CANCELLED", "bg-slate-100 text-slate-500"],
};
const GPS: Record<string, string> = {
  agrees: "GPS agrees",
  disagrees: "⚠ GPS disagrees",
  no_site: "GPS: job has no site",
  not_checked: "No GPS on this truck",
};
const WHY: Record<string, string> = {
  covered: "Covered by earlier note",
  not_moved: "Didn't move (under 5 km)",
  may_come: "Note may still come",
  no_gps: "No GPS, no note",
  moved_no_note: "Moved, no note",
  left_out: "Standby / Yard",
};
const btn = "rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-50";

function Badge({ level }: { level: string }) {
  const [t, c] = LEVEL[level] ?? [level, "bg-slate-100"];
  return <span className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-bold ${c}`}>{t}</span>;
}

export function RunNow({ from, to }: { from: string; to: string }) {
  const [msg, setMsg] = useState<MatchState>({});
  const [pending, start] = useTransition();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button className={`${btn} border border-slate-300 bg-white text-slate-700`} disabled={pending} data-testid="run-now"
        onClick={() => start(async () => setMsg(await runNow(from, to)))}>
        {pending ? "Checking…" : "Check these dates now"}
      </button>
      {msg.error && <span role="alert" className="text-sm text-red-700">{msg.error}</span>}
      {msg.ok && <span role="status" className="text-sm text-green-800">{msg.ok}</span>}
    </div>
  );
}

export function LinkList({ rows }: { rows: LinkRow[] }) {
  // the last decision stays shown here: the card itself may leave this list once saved
  const [flash, setFlash] = useState<string | null>(null);
  return (
    <>
      {flash && <p role="status" className="mt-3 rounded bg-green-50 px-2 py-1 text-sm text-green-800" data-testid="flash">{flash}</p>}
      {rows.length ? (
        <ul className="mt-3 grid gap-2" data-testid="links">
          {rows.map((r) => <LinkCard key={r.id} r={r} onDone={(m) => setFlash(`${r.ethos_name}: ${m}`)} />)}
        </ul>
      ) : (
        <p className="mt-3 rounded-lg bg-slate-50 px-3 py-4 text-center text-sm text-slate-600">Nothing here ✓</p>
      )}
    </>
  );
}

function LinkCard({ r, onDone }: { r: LinkRow; onDone: (msg: string) => void }) {
  const [open, setOpen] = useState<null | "confirm" | "line" | "reject">(null);
  const [note, setNote] = useState("");
  const [opts, setOpts] = useState<LineOption[] | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const [msg, setMsg] = useState<MatchState>({});
  const [pending, start] = useTransition();
  const done = (x: MatchState) => { setMsg(x); if (x.ok) { setOpen(null); onDone(x.ok); } };
  const chooseLine = () => {
    setOpen("line");
    if (!opts) start(async () => { const x = await lineOptions(r.id); if (x.error) setMsg({ error: x.error }); setOpts(x.rows ?? []); });
  };
  const decided = r.state !== "auto";
  const file = r.note_file ?? (r.kind === "note" ? "no Job File in Ethos" : "");
  return (
    <li className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm" data-link={r.ethos_name} data-level={r.level}>
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 font-semibold">
          {r.plate ?? "No truck"} · {formatDate(r.rec_date)}
          <span className="block break-all font-mono text-xs font-normal text-slate-500">
            {r.ethos_name}{r.kind === "trip" ? " (trip)" : ""}
          </span>
        </p>
        <Badge level={r.level} />
      </div>
      <p className="mt-1 text-sm">{r.reason}</p>
      <p className="text-xs text-slate-500 break-words">
        Ethos: {file}{r.ethos_client ? ` · ${r.ethos_client}` : ""}{r.slips ? ` · slip ${r.slips}` : ""}{r.ethos_status ? ` · ${r.ethos_status}` : ""}
      </p>
      {r.unit_date && (
        <p className="text-xs text-slate-500 break-words">
          Allocation {formatDate(r.unit_date)}: {r.line_client ?? "no client"} · {r.route} · {r.line_file ?? "no Job File"}
          {r.job_type ? ` · ${r.job_type}` : ""}
        </p>
      )}
      <p className="mt-1 flex flex-wrap gap-1 text-xs">
        {r.method && <span className="rounded bg-slate-100 px-1.5 py-0.5">{r.method}</span>}
        {r.gps && <span className={`rounded px-1.5 py-0.5 ${r.gps === "disagrees" ? "bg-red-50 font-semibold text-red-800" : "bg-slate-100"}`}>{GPS[r.gps]}</span>}
        {r.suggest_file && <span className="rounded bg-sky-50 px-1.5 py-0.5 text-sky-900">adds {r.suggest_file} on confirm</span>}
        {r.ready && <span className="rounded bg-green-50 px-1.5 py-0.5 font-semibold text-green-800">Ready to bill</span>}
      </p>
      {decided && (
        <p className="mt-1 rounded bg-slate-50 px-2 py-1 text-xs text-slate-700">
          {r.state === "confirmed" ? "Confirmed" : "Not this truck"} by {r.decided_by_name ?? "job control"}
          {r.decided_at ? `, ${formatDate(r.decided_at.slice(0, 10))}` : ""}{r.decision_note ? ` · “${r.decision_note}”` : ""}
        </p>
      )}

      {r.kind === "note" && (
        <div className="mt-2 flex flex-wrap gap-2">
          {r.state !== "confirmed" && r.line_id && (
            <button className={`${btn} bg-brand-700 text-white`} disabled={pending} onClick={() => setOpen(open === "confirm" ? null : "confirm")}>Confirm</button>
          )}
          {r.plate !== null && r.state !== "confirmed" && (
            <button className={`${btn} border border-slate-300 bg-white text-slate-700`} disabled={pending} onClick={chooseLine}>Choose line…</button>
          )}
          {r.state !== "rejected" && r.line_id && (
            <button className={`${btn} border border-slate-300 bg-white text-slate-700`} disabled={pending} onClick={() => setOpen(open === "reject" ? null : "reject")}>Not this truck</button>
          )}
          {decided && (
            <button className={`${btn} border border-slate-300 bg-white text-slate-700`} disabled={pending}
              onClick={() => start(async () => done(await resetLink(r.id)))}>Back to automatic</button>
          )}
        </div>
      )}
      {r.kind === "trip" && <p className="mt-1 text-xs text-slate-500">A trip follows its delivery note: decide on the note.</p>}

      {open && (
        <div className="mt-2 grid gap-2 rounded-lg bg-slate-50 p-2">
          {open === "line" && (
            <fieldset className="grid gap-1">
              <legend className="text-sm font-medium">This truck&apos;s allocation lines (week before the note)</legend>
              {!opts && <p className="text-sm text-slate-500">Loading…</p>}
              {opts?.length === 0 && <p className="text-sm text-slate-600">No allocation line for this truck in that week.</p>}
              {opts?.map((o) => (
                <label key={o.line_id} className="flex items-start gap-2 rounded border border-slate-200 bg-white p-2 text-sm">
                  <input type="radio" name={`line-${r.id}`} className="mt-1" checked={line === o.line_id} onChange={() => setLine(o.line_id)} />
                  <span className="min-w-0 break-words">
                    <b>{formatDate(o.date)}</b> · {o.client ?? "no client"} · {o.route}
                    <span className="block text-xs text-slate-500">{o.job_files || "no Job File"}{o.job_type ? ` · ${o.job_type}` : ""}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          <label className="grid gap-1 text-sm">
            <span className="font-medium">Note (optional)</span>
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder={open === "reject" ? "e.g. the note belongs to KDA 123B" : "e.g. checked the gate pass"} />
          </label>
          {open === "reject" ? (
            <button className={`${btn} bg-slate-800 text-white`} disabled={pending} onClick={() => start(async () => done(await rejectLink(r.id, note)))}>Save: not this truck</button>
          ) : (
            <button className={`${btn} bg-brand-700 text-white`} disabled={pending || (open === "line" && !line)}
              onClick={() => start(async () => done(await confirmLink(r.id, open === "line" ? line : null, note)))}>
              {open === "line" ? "Confirm this line" : "Confirm"}
            </button>
          )}
          {(r.suggest_file || (r.note_file && !r.line_file)) && open !== "reject" && (
            <p className="text-xs text-slate-600">Confirming adds {r.suggest_file ?? r.note_file} to the allocation where it has no Job File. A Job File chosen by staff is kept.</p>
          )}
        </div>
      )}
      {msg.error && <p role="alert" className="mt-2 rounded bg-red-50 px-2 py-1 text-sm text-red-700">{msg.error}</p>}
    </li>
  );
}

export function DayList({ rows }: { rows: DayRow[] }) {
  if (!rows.length) return <p className="mt-3 rounded-lg bg-slate-50 px-3 py-4 text-center text-sm text-slate-600">Nothing here ✓</p>;
  return (
    <ul className="mt-3 grid gap-2" data-testid="days">
      {rows.map((d) => (
        <li key={`${d.truck_id}-${d.date}-${d.job_id}`} className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm" data-why={d.why ?? d.level ?? ""}>
          <div className="flex items-start justify-between gap-2">
            <p className="min-w-0 font-semibold">
              {d.plate} · {formatDate(d.date)}
              <span className="block text-xs font-normal text-slate-500">{d.job_type ?? ""}{d.shunting ? " · shunting" : ""}</span>
            </p>
            {d.level ? <Badge level={d.level} /> : (
              <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-bold ${d.why === "moved_no_note" ? "bg-red-100 text-red-800" : "bg-slate-100 text-slate-700"}`}>
                {WHY[d.why ?? ""] ?? d.why}
              </span>
            )}
          </div>
          <p className="mt-1 text-sm break-words">{d.client ?? "no client"} · {d.route}</p>
          <p className="text-xs text-slate-500 break-words">
            {d.job_files || "no Job File"}{d.km != null ? ` · ${Math.round(Number(d.km))} km on GPS` : ""}{d.notes ? ` · ${d.notes}` : ""}
          </p>
        </li>
      ))}
    </ul>
  );
}
