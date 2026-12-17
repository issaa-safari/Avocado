"use client";
import { useId, useMemo, useRef, useState } from "react";

export type ComboOption = { id: string; label: string; hint?: string; warn?: boolean };

type Props = {
  label: string;
  options: ComboOption[];
  value: string | null;
  onChange: (id: string | null) => void;
  /** Called with the typed text when the user picks "+ Add …". */
  onAdd?: (text: string) => void;
  placeholder?: string;
  error?: string;
  /** Compare ignoring spaces/punctuation (plates). */
  compact?: boolean;
  maxResults?: number;
};

const squash = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

/**
 * Search-as-you-type picker that works on cheap Android phones: a plain input
 * with a tappable list underneath. "+ Add …" appears when nothing matches exactly.
 */
export function Combobox({ label, options, value, onChange, onAdd, placeholder, error, compact, maxResults = 8 }: Props) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const selected = options.find((o) => o.id === value) ?? null;

  const { matches, exact } = useMemo(() => {
    const q = query.trim();
    if (!q) return { matches: options.slice(0, maxResults), exact: false };
    const norm = compact ? squash : (s: string) => s.toUpperCase().replace(/\s+/g, " ");
    const nq = norm(q);
    const starts: ComboOption[] = [];
    const contains: ComboOption[] = [];
    for (const o of options) {
      const nl = norm(o.label);
      if (nl.startsWith(nq)) starts.push(o);
      else if (nl.includes(nq)) contains.push(o);
    }
    return {
      matches: [...starts, ...contains].slice(0, maxResults),
      exact: options.some((o) => norm(o.label) === nq),
    };
  }, [options, query, compact, maxResults]);

  function pick(o: ComboOption) {
    onChange(o.id);
    setQuery("");
    setOpen(false);
    inputRef.current?.blur();
  }

  const showAdd = !!onAdd && query.trim().length > 0 && !exact;

  return (
    <div className="relative">
      <label htmlFor={id} className="label">
        {label}
      </label>
      <div className="relative">
        <input
          ref={inputRef}
          id={id}
          className={`input pr-10 ${error ? "border-red-500 focus:border-red-500 focus:ring-red-100" : ""} ${
            selected && !open ? "font-medium" : ""
          }`}
          role="combobox"
          aria-expanded={open}
          aria-controls={`${id}-list`}
          aria-invalid={!!error}
          autoComplete="off"
          autoCapitalize={compact ? "characters" : "words"}
          placeholder={selected ? selected.label : (placeholder ?? "Search…")}
          value={open ? query : (selected?.label ?? "")}
          onFocus={() => {
            setQuery("");
            setOpen(true);
          }}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (matches[0] && (exact || !showAdd)) pick(matches[0]);
              else if (showAdd) {
                onAdd!(query.trim());
                setOpen(false);
              }
            } else if (e.key === "Escape") setOpen(false);
          }}
        />
        {selected && !open && (
          <button
            type="button"
            aria-label={`Clear ${label}`}
            className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-xl text-slate-400"
            onClick={() => onChange(null)}
          >
            ×
          </button>
        )}
      </div>
      {selected?.hint && !open && (
        <p className={`mt-1 text-xs ${selected.warn ? "text-amber-700" : "text-slate-500"}`}>{selected.hint}</p>
      )}
      {error && <p className="mt-1 text-sm text-red-700">{error}</p>}
      {open && (matches.length > 0 || showAdd) && (
        <ul
          id={`${id}-list`}
          role="listbox"
          className="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded-lg border border-slate-200 bg-white shadow-lg"
        >
          {matches.map((o) => (
            <li
              key={o.id}
              role="option"
              aria-selected={o.id === value}
              className="cursor-pointer border-b border-slate-100 px-3 py-3 last:border-0 active:bg-brand-50"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(o)}
            >
              <span className="font-medium">{o.label}</span>
              {o.hint && <span className={`block text-xs ${o.warn ? "text-amber-700" : "text-slate-500"}`}>{o.hint}</span>}
            </li>
          ))}
          {showAdd && (
            <li
              role="option"
              aria-selected={false}
              className="cursor-pointer px-3 py-3 font-medium text-brand-700 active:bg-brand-50"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onAdd!(query.trim());
                setOpen(false);
                inputRef.current?.blur();
              }}
            >
              + Add “{query.trim()}”
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
