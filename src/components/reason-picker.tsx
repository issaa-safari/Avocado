"use client";
import { useId } from "react";

/** A reason from a short list, plus a note (required for "Other"). Big tap targets for phones. */
export function ReasonPicker({
  label,
  options,
  value,
  note,
  onChange,
  error,
  noteLabel = "Note (optional)",
}: {
  label: string;
  options: readonly { id: string; label: string }[];
  value: string;
  note: string;
  onChange: (v: { reason: string; note: string }) => void;
  error?: string;
  noteLabel?: string;
}) {
  const id = useId();
  return (
    <fieldset className="space-y-2">
      <legend className="label">{label}</legend>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={label}>
        {options.map((o) => (
          <label
            key={o.id}
            className={`flex min-h-11 cursor-pointer items-center rounded-full border px-3 text-sm ${
              value === o.id ? "border-brand-700 bg-brand-700 text-white" : "border-slate-300 bg-white text-slate-800"
            }`}
          >
            <input
              type="radio"
              className="sr-only"
              name={id}
              value={o.id}
              checked={value === o.id}
              onChange={() => onChange({ reason: o.id, note })}
            />
            {o.label.replace(/ \(.*\)$/, "")}
          </label>
        ))}
      </div>
      <div>
        <label className="sr-only" htmlFor={`${id}-note`}>
          {noteLabel}
        </label>
        <input
          id={`${id}-note`}
          className="input py-2"
          placeholder={value === "other" ? "Type the reason" : noteLabel}
          value={note}
          onChange={(e) => onChange({ reason: value, note: e.target.value })}
        />
      </div>
      {error && <p className="text-sm text-red-700">{error}</p>}
    </fieldset>
  );
}
