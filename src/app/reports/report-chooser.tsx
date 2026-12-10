"use client";
import { useState } from "react";
import { ReportPanel } from "@/components/report-panel";
import { addDays, formatDate } from "@/lib/dates";
import { SHIFTS, SLOTS, defaultShift, slotLabel, type Shift, type Slot } from "@/lib/shift";

type Props = {
  today: string;
  minDate?: string;
  bases: { id: string; label: string }[];
  canPickBase: boolean;
  defaultBase: string;
  canAllocation: boolean;
  /** Bases that run shifts (Mombasa shunting). */
  shiftBases: string[];
};

export function ReportChooser({ today, minDate, bases, canPickBase, defaultBase, canAllocation, shiftBases }: Props) {
  // Shift reports are only for Mombasa shunting: staff at other bases don't get them.
  const canShift = canPickBase ? shiftBases.length > 0 : shiftBases.includes(defaultBase);
  const [kind, setKind] = useState<"allocation" | "shift">(canAllocation || !canShift ? "allocation" : "shift");
  const [date, setDate] = useState(today);
  const [shift, setShift] = useState<Shift>(() => defaultShift().shift);
  const [base, setBase] = useState(defaultBase);
  // Mombasa: the whole day's allocation or one shift's
  const [slot, setSlot] = useState<Slot>("day");
  const slotted = kind === "allocation" && shiftBases.includes(base);
  const kinds = (["allocation", "shift"] as const).filter((k) => (k === "allocation" ? canAllocation : canShift));
  const baseChoices = kind === "shift" ? bases.filter((b) => shiftBases.includes(b.id)) : bases;

  function pickKind(k: "allocation" | "shift") {
    setKind(k);
    if (k === "shift" && !shiftBases.includes(base) && shiftBases[0]) setBase(shiftBases[0]);
  }

  if (kinds.length === 0) {
    return (
      <div className="card mt-4">
        <p className="text-sm text-slate-600">Shift reports are only for Mombasa shunting. There are no reports for your base.</p>
      </div>
    );
  }

  return (
    <div className="mt-4">
      <div className="card space-y-3">
        <div className={`grid gap-2 ${kinds.length > 1 ? "grid-cols-2" : "grid-cols-1"}`} role="group" aria-label="Report">
          {kinds.map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={kind === k}
              className={`rounded-lg border px-3 py-2 font-semibold ${kind === k ? "border-brand-700 bg-brand-700 text-white" : "border-slate-300 bg-white"}`}
              onClick={() => pickKind(k)}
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
                {baseChoices.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
        {slotted && (
          <div className="grid grid-cols-4 gap-1" role="group" aria-label="Allocation for">
            {SLOTS.map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={s === slot}
                className={`rounded-lg border px-2 py-2 text-sm font-semibold ${s === slot ? "border-brand-700 bg-brand-700 text-white" : "border-slate-300 bg-white"}`}
                onClick={() => setSlot(s)}
              >
                {s === "day" ? "Whole day" : s}
              </button>
            ))}
          </div>
        )}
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
          {kind === "allocation" ? (slotted && slot !== "day" ? `${slotLabel(slot)} allocation` : "Allocation") : `${shift} shift`} ·{" "}
          {formatDate(date)}
          {canPickBase ? ` · ${bases.find((b) => b.id === base)?.label ?? base}` : ""}
        </p>
      </div>
      <ReportPanel
        kind={kind}
        date={date}
        base={base}
        shift={kind === "shift" ? shift : slotted && slot !== "day" ? slot : undefined}
      />
    </div>
  );
}
