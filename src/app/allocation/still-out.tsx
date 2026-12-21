"use client";
import { useState } from "react";
import type { Option } from "@/lib/allocation";
import { formatDate } from "@/lib/dates";
import { whenText, type StillOutAnswer, type StillOutAsk, type TruckProgress } from "@/lib/progress";
import { TruckProgressCard } from "./truck-progress";

/** Trucks that left on an earlier day and are not back: they stay on their first job and Job File. */
export function StillOutSection({ rows, problems, canEdit }: { rows: TruckProgress[]; problems: Option[]; canEdit: boolean }) {
  if (!rows.length) return null;
  return (
    <section aria-label="Still out" className="mt-4 rounded-lg border-2 border-amber-300 bg-amber-50 p-3">
      <h2 className="font-semibold text-amber-900">Still out from earlier days ({rows.length})</h2>
      <p className="text-xs text-amber-900">
        They stay on their first job and Job File until they are back in the yard. Move them on here, or put them on a new job.
      </p>
      <ul className="mt-2 space-y-2">
        {rows.map((p) => (
          <li key={p.line_id} className="rounded-lg bg-white p-2">
            <p className="text-sm">
              <span className="font-semibold">{p.plate}</span> · from {formatDate(p.line_date)}
              {p.client ? ` · ${p.client}` : ""}
              {p.job_file ? <span className="text-slate-500"> · {p.job_file}</span> : null}
            </p>
            <TruckProgressCard p={p} problems={problems} canEdit={canEdit} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Saving found trucks still out from an earlier day: back in yard, or moved to this job? (logged) */
export function StillOutDialog({
  asks,
  saving,
  onAnswer,
  onCancel,
}: {
  asks: StillOutAsk[];
  saving: boolean;
  onAnswer: (answers: Record<string, StillOutAnswer>) => void;
  onCancel: () => void;
}) {
  const [answers, setAnswers] = useState<Record<string, StillOutAnswer>>({});
  const done = asks.every((a) => answers[a.line_id]);
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/40 p-4 sm:items-center" role="dialog" aria-modal="true" aria-label="Trucks still out">
      <div className="max-h-[90vh] w-full max-w-lg space-y-3 overflow-y-auto rounded-xl bg-white p-4 shadow-xl">
        <h2 className="font-semibold">{asks.length === 1 ? "This truck is still out" : `${asks.length} trucks are still out`}</h2>
        <p className="text-sm text-slate-600">They left on an earlier day and are not back in the yard. What happened?</p>
        {asks.map((a) => (
          <fieldset key={a.line_id} className="rounded-lg border border-slate-200 p-2">
            <legend className="px-1 text-sm font-semibold">{a.plate}</legend>
            <p className="text-sm text-slate-700">
              From {formatDate(a.date)}
              {a.client ? ` · ${a.client}` : ""} · {a.step_label}
              {a.step_at ? ` since ${whenText(a.step_at, a.date)}` : ""}
              {a.job_file ? <span className="block text-xs text-slate-500">{a.job_file}</span> : null}
            </p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {(
                [
                  ["yard", "It's back in the yard"],
                  ["move", "Move it to this job"],
                ] as [StillOutAnswer, string][]
              ).map(([v, label]) => (
                <label
                  key={v}
                  className={`flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border px-2 py-2 text-sm ${answers[a.line_id] === v ? "border-brand-700 bg-brand-50" : "border-slate-300"}`}
                >
                  <input type="radio" name={`still-${a.line_id}`} value={v} checked={answers[a.line_id] === v} onChange={() => setAnswers((x) => ({ ...x, [a.line_id]: v }))} />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
        ))}
        <p className="text-xs text-slate-500">
          Moving it finishes the earlier job for this truck. If the new job is the same work (same client and Job File or To place), it carries on
          at the step it is at.
        </p>
        <div className="flex gap-2">
          <button type="button" className="btn-primary flex-1" disabled={!done || saving} onClick={() => onAnswer(answers)}>
            {saving ? "Saving…" : "Save"}
          </button>
          <button type="button" className="btn-secondary" onClick={onCancel}>
            Back
          </button>
        </div>
      </div>
    </div>
  );
}
