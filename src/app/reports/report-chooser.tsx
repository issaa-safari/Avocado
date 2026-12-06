"use client";
import { useState } from "react";
import { ReportPanel } from "@/components/report-panel";
import { addDays, formatDate } from "@/lib/dates";
import { SHIFTS, defaultShift, type Shift } from "@/lib/shift";

type Props = {
  today: string;
  minDate?: string;
  bases: { id: string; label: string }[];
  canPickBase: boolean;
  defaultBase: string;
  canAllocation: boolean;
};

export function ReportChooser({ today, minDate, bases, canPickBase, defaultBase, canAllocation }: Props) {
  const [kind, setKind] = useState<"allocation" | "shift">(canAllocation ? "allocation" : "shift");
  const [date, setDate] = useState(today);
  const [shift, setShift] = useState<Shift>(() => defaultShift().shift);
  const [base, setBase] = useState(defaultBase);

  return (
    <div className="mt-4">
      <div className="card space-y-3">
        <div className="grid grid-cols-2 gap-2" role="group" aria-label="Report">
          {(["allocation", "shift"] as const).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={kind === k}
              className={`rounded-lg border px-3 py-2 font-semibold ${kind === k ? "border-brand-700 bg-brand-700 text-white" : "border-slate-300 bg-white"}`}
              onClick={() => setKind(k)}
            >
              {k === "allocation" ? "Allocation" : "Shift report"}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-3">
          <div>
            <label htmlFor="rep-date" className="label">
              Date
            </label>
            <input id="rep-date" type="date" className="input" value={date} min={minDate} max={addDays(today, 1)} onChange={(e) => e.target.value && setDate(e.target.value)} />
          </div>
          {canPickBase && (
            <div>
              <label htmlFor="rep-base" className="label">
                Base
              </label>
              <select id="rep-base" className="input" value={base} onChange={(e) => setBase(e.target.value)}>
                {bases.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
        {kind === "shift" && (
          <div className="flex gap-1 overflow-x-auto" role="group" aria-label="Shift">
            {SHIFTS.map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={s === shift}
                className={`min-w-14 flex-1 rounded-lg border px-3 py-2 text-sm font-semibold ${s === shift ? "border-brand-700 bg-brand-700 text-white" : "border-slate-300 bg-white"}`}
                onClick={() => setShift(s)}
              >
                {s}
              </button>
            ))}
          </div>
        )}
        <p className="text-xs text-slate-500">
          {kind === "allocation" ? "Allocation" : `${shift} shift`} · {formatDate(date)}
          {canPickBase ? ` · ${bases.find((b) => b.id === base)?.label ?? base}` : ""}
        </p>
      </div>
      <ReportPanel kind={kind} date={date} base={base} shift={kind === "shift" ? shift : undefined} />
    </div>
  );
}
