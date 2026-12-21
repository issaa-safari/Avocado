"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { Option } from "@/lib/allocation";
import {
  STEPS,
  finishedText,
  fromNairobiLocal,
  nairobiLocalNow,
  nextStep,
  siteTimeText,
  sourceText,
  stepIndex,
  stepLabel,
  stepTimes,
  whenText,
  type StepKey,
  type TruckProgress,
} from "@/lib/progress";
import { setTruckProblem, setTruckStep } from "./actions";

/** A truck's steps on its job: where it is, since when and who said so, the next step, a problem, corrections. */
export function TruckProgressCard({ p, problems, canEdit }: { p: TruckProgress; problems: Option[]; canEdit: boolean }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [fixing, setFixing] = useState(false);
  const [fixStep, setFixStep] = useState<StepKey>(p.step);
  const [fixAt, setFixAt] = useState(nairobiLocalNow());
  const [fixWhy, setFixWhy] = useState("");

  const idx = stepIndex(p.step);
  const times = stepTimes(p.steps);
  const current = times[p.step];
  const next = nextStep(p.step);
  const finished = finishedText(p);
  const siteTime = siteTimeText(p);
  const editable = canEdit && p.can_move && p.finished_how !== "moved";
  const problemId = problems.find((o) => o.label === p.problem)?.id ?? "";
  const history = p.steps.filter((r) => r.kind !== "step" || r.step !== "allocated");

  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, after?: () => void) =>
    start(async () => {
      setError(null);
      let r;
      try {
        r = await fn();
      } catch {
        r = { ok: false, error: "No network. Nothing was changed — try again when you have signal." };
      }
      if (!r.ok) return setError(r.error ?? "Could not save.");
      after?.();
      router.refresh();
    });

  return (
    <div className="mt-2 rounded-lg bg-slate-50 p-2" aria-label={`Progress of ${p.plate}`}>
      <ol className="flex gap-0.5" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li
            key={s.key}
            title={`${s.label}${times[s.key] ? ` ${whenText(times[s.key]!.at, p.line_date)}` : ""}`}
            aria-label={`${s.label}${i < idx ? " (done)" : i === idx ? " (now)" : ""}`}
            className={`h-1.5 flex-1 rounded-full ${i < idx ? "bg-brand-600" : i === idx ? "bg-accent-500" : "bg-slate-200"}`}
          />
        ))}
      </ol>
      <p className="mt-1.5 text-sm">
        <span className="font-semibold">{stepLabel(p.step)}</span>
        {current && (
          <span className="text-slate-600">
            {" "}
            {whenText(current.at, p.line_date)} · {sourceText(current)}
          </span>
        )}
        {p.problem && <span className="ml-2 rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-800">{p.problem}</span>}
      </p>
      {finished && <p className="text-xs font-medium text-green-800">{finished}</p>}
      {siteTime && (
        <p className="text-xs text-slate-700">
          {siteTime}
          {p.site_name && p.site_time_source === "gps" ? ` · ${p.site_name}` : ""}
        </p>
      )}
      {p.hints.map((h) => (
        <p key={h} className="text-xs text-amber-800">
          ⚠ {h}
        </p>
      ))}

      {editable && !p.finished_at && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {next && (
            <button
              type="button"
              className="btn-primary min-h-10 py-1.5 text-sm"
              disabled={busy}
              onClick={() => run(() => setTruckStep(p.line_id, next.key))}
            >
              → {next.label}
            </button>
          )}
          <label className="sr-only" htmlFor={`${p.line_id}-problem`}>
            Problem on {p.plate}
          </label>
          <select
            id={`${p.line_id}-problem`}
            className="input w-auto py-1.5 text-sm"
            value={problemId}
            disabled={busy}
            onChange={(e) => run(() => setTruckProblem(p.line_id, e.target.value || null))}
          >
            <option value="">{p.problem ? "Clear the problem" : "No problem"}</option>
            {problems.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
      )}
      {editable && (
        <button type="button" className="mt-1 text-xs font-medium text-brand-700 underline" onClick={() => setFixing((f) => !f)}>
          {fixing ? "Close" : p.finished_at ? "Correct (not back yet?)" : "Correct a step or time"}
        </button>
      )}
      {fixing && (
        <div className="mt-2 space-y-2 rounded-lg border border-slate-200 bg-white p-2">
          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor={`${p.line_id}-fix-step`}>
                Step
              </label>
              <select id={`${p.line_id}-fix-step`} className="input py-1.5 text-sm" value={fixStep} onChange={(e) => setFixStep(e.target.value as StepKey)}>
                {STEPS.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label" htmlFor={`${p.line_id}-fix-at`}>
                When (Nairobi time)
              </label>
              <input id={`${p.line_id}-fix-at`} type="datetime-local" className="input py-1.5 text-sm" value={fixAt} onChange={(e) => setFixAt(e.target.value)} />
            </div>
          </div>
          <div>
            <label className="label" htmlFor={`${p.line_id}-fix-why`}>
              Why? <span className="font-normal text-slate-500">(needed to go back or change a time)</span>
            </label>
            <input id={`${p.line_id}-fix-why`} className="input py-1.5 text-sm" value={fixWhy} onChange={(e) => setFixWhy(e.target.value)} maxLength={200} />
          </div>
          <button
            type="button"
            className="btn-primary min-h-10 py-1.5 text-sm"
            disabled={busy || !fixAt}
            onClick={() =>
              run(
                () => setTruckStep(p.line_id, fixStep, fromNairobiLocal(fixAt), fixWhy.trim() || null),
                () => {
                  setFixing(false);
                  setFixWhy("");
                },
              )
            }
          >
            Save correction
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-1 text-xs text-red-800">
          {error}
        </p>
      )}
      {history.length > 0 && (
        <details className="mt-1 text-xs">
          <summary className="cursor-pointer text-brand-700">History ({history.length})</summary>
          <ol className="mt-1 space-y-0.5">
            {history.map((r, i) => (
              <li key={i}>
                <span className="tabular-nums text-slate-500">{whenText(r.at, p.line_date)}</span>{" "}
                {r.kind === "step" || r.kind === "carried"
                  ? stepLabel(r.step)
                  : r.kind === "problem"
                    ? `Problem: ${r.note}`
                    : r.kind === "problem_cleared"
                      ? `Problem cleared (${r.note})`
                      : r.note}
                {r.kind !== "moved" && r.kind !== "problem" && r.kind !== "problem_cleared" && <span className="text-slate-500"> · {sourceText(r)}</span>}
                {(r.kind === "problem" || r.kind === "problem_cleared") && r.by && <span className="text-slate-500"> · {r.by}</span>}
                {r.reason && <span className="text-slate-500"> · why: {r.reason}</span>}
              </li>
            ))}
          </ol>
        </details>
      )}
    </div>
  );
}
