"use client";
import { useActionState, useMemo, useState, useTransition } from "react";
import { Combobox } from "@/components/combobox";
import type { Option } from "@/lib/allocation";
import { formatDate } from "@/lib/dates";
import { differentGpsUnits, likelyDuplicates, type MasterList, type MasterRow } from "@/lib/master";
import { markReviewed, mergeMaster, saveMaster, setActive, type MasterState } from "./actions";

type Props = {
  list: MasterList;
  rows: MasterRow[];
  bases: Option[];
  drivers: Option[];
  trailers: Option[];
  initialReview: boolean;
};

function Message({ state }: { state: MasterState }) {
  if (state.error)
    return (
      <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
        {state.error}
      </p>
    );
  if (state.ok)
    return (
      <p role="status" className="rounded-lg bg-green-50 px-3 py-2 text-sm text-green-800">
        {state.ok}
      </p>
    );
  return null;
}

const TRUCK_TYPES: [string, string][] = [
  ["flatbed", "Flatbed"],
  ["coil_carrier", "Coil carrier"],
  ["other", "Other"],
];

function Fields({ list, row, bases, drivers, trailers }: Omit<Props, "rows" | "initialReview"> & { row?: MasterRow }) {
  const [driver, setDriver] = useState(row?.usual_driver_id ?? null);
  const [trailer, setTrailer] = useState(row?.usual_trailer_id ?? null);
  const baseSelect = (
    <div>
      <label className="label">Base</label>
      <select name="base_id" className="input" defaultValue={row?.base_id ?? ""}>
        <option value="">—</option>
        {bases.map((b) => (
          <option key={b.id} value={b.id}>
            {b.label}
          </option>
        ))}
      </select>
    </div>
  );
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <input type="hidden" name="kind" value={list.kind} />
      {row && <input type="hidden" name="id" value={row.id} />}
      <div>
        <label className="label">{list.nameLabel}</label>
        <input
          name="name"
          className="input"
          defaultValue={row?.name}
          required
          autoCapitalize={list.nameCol === "plate" ? "characters" : "words"}
          placeholder={list.kind === "truck" ? "KDX566S" : list.kind === "trailer" ? "ZJ3202" : undefined}
        />
      </div>
      {list.kind === "truck" && (
        <>
          {baseSelect}
          <div>
            <label className="label">Type</label>
            <select name="type" className="input" defaultValue={row?.type ?? "other"}>
              {TRUCK_TYPES.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Own or hired</label>
            <select name="ownership" className="input" defaultValue={row?.ownership ?? "own"}>
              <option value="own">Own</option>
              <option value="hired">Hired</option>
            </select>
          </div>
          <div>
            <input type="hidden" name="usual_driver_id" value={driver ?? ""} />
            <Combobox label="Usual driver" options={drivers} value={driver} onChange={setDriver} />
          </div>
          <div>
            <input type="hidden" name="usual_trailer_id" value={trailer ?? ""} />
            <Combobox label="Usual trailer" options={trailers} value={trailer} onChange={setTrailer} compact />
          </div>
          <div>
            <label className="label" htmlFor="wialon_unit_id">
              GPS unit (Wialon ID)
            </label>
            <input
              id="wialon_unit_id"
              name="wialon_unit_id"
              className="input"
              inputMode="numeric"
              defaultValue={row?.wialon_unit_id ?? ""}
              placeholder="Empty = No GPS"
            />
          </div>
        </>
      )}
      {list.kind === "trailer" && (
        <div>
          <label className="label">Type (optional)</label>
          <input name="type" className="input" defaultValue={row?.type ?? ""} />
        </div>
      )}
      {list.kind === "driver" && (
        <>
          {baseSelect}
          <div>
            <label className="label">Phone (optional)</label>
            <input name="phone" className="input" inputMode="tel" defaultValue={row?.phone ?? ""} />
          </div>
          <div>
            <label className="label">Licence no. (optional)</label>
            <input name="licence_no" className="input" defaultValue={row?.licence_no ?? ""} />
          </div>
        </>
      )}
      {list.kind === "client" && (
        <div>
          <label className="label" htmlFor="free_hours">
            Free hours at the customer
          </label>
          <input
            id="free_hours"
            name="free_hours"
            className="input"
            inputMode="decimal"
            defaultValue={row?.free_hours != null ? String(Number(row.free_hours)) : "3"}
            placeholder="3"
          />
          <p className="mt-1 text-xs text-slate-500">Time on site before waiting time counts (GPS).</p>
        </div>
      )}
      {list.kind === "cargo_type" && (
        <div>
          <label className="label">Counted in</label>
          <select name="default_unit_type" className="input" defaultValue={row?.default_unit_type ?? ""}>
            <option value="">Trips only</option>
            <option value="containers">Containers</option>
            <option value="coils">Coils</option>
            <option value="bags">Bags</option>
          </select>
        </div>
      )}
    </div>
  );
}

function AddForm(p: Omit<Props, "rows" | "initialReview">) {
  const [state, action, pending] = useActionState(saveMaster, {});
  const [n, setN] = useState(0); // remount to clear the form after adding
  return (
    <details className="card mt-4" open={false}>
      <summary className="cursor-pointer font-semibold text-brand-700">+ Add a {p.list.one}</summary>
      <form
        key={n}
        action={async (f) => {
          await action(f);
          setN((x) => x + 1);
        }}
        className="mt-3 space-y-3"
      >
        <Fields {...p} />
        <Message state={state} />
        <button className="btn-primary" disabled={pending}>
          {pending ? "Adding…" : `Add ${p.list.one}`}
        </button>
      </form>
    </details>
  );
}

function EditForm(p: Omit<Props, "rows" | "initialReview"> & { row: MasterRow; onDone: () => void }) {
  const [state, action, pending] = useActionState(async (prev: MasterState, f: FormData) => {
    const r = await saveMaster(prev, f);
    if (r.ok) p.onDone();
    return r;
  }, {});
  return (
    <form action={action} className="mt-3 space-y-3 rounded-lg bg-slate-50 p-3">
      <Fields {...p} />
      <Message state={state} />
      <div className="flex gap-2">
        <button className="btn-primary" disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </button>
        <button type="button" className="btn-secondary" onClick={p.onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function MergeBox({
  list,
  row,
  others,
  suggestions,
  onDone,
}: {
  list: MasterList;
  row: MasterRow;
  others: Option[];
  suggestions: { id: string; name: string }[];
  onDone: (s: MasterState) => void;
}) {
  const [into, setInto] = useState<string | null>(suggestions[0]?.id ?? null);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const target = others.find((o) => o.id === into);
  return (
    <div className="mt-3 space-y-3 rounded-lg border-2 border-accent-500 bg-amber-50 p-3" role="group" aria-label={`Merge ${row.name}`}>
      <p className="text-sm">
        <strong>{row.name}</strong> is a duplicate of:
      </p>
      <Combobox label={`Keep this ${list.one}`} options={others} value={into} onChange={setInto} compact={list.nameCol === "plate"} />
      {target && (
        <p className="text-sm text-slate-700">
          Everything recorded for <strong>{row.name}</strong> (allocations{list.kind === "truck" ? ", trips" : ""}
          {list.kind === "driver" || list.kind === "trailer" ? ", usual truck" : ""}) moves to <strong>{target.label}</strong>.{" "}
          <strong>{row.name}</strong> is hidden from the lists. This can&apos;t be undone from the app.
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn-primary"
          disabled={!target || pending}
          onClick={() =>
            start(async () => {
              const r = await mergeMaster(list.kind, row.id, into!);
              if (r.error) setError(r.error);
              else onDone(r);
            })
          }
        >
          {pending ? "Merging…" : target ? `Merge into ${target.label}` : "Choose who to keep"}
        </button>
        <button type="button" className="btn-secondary" onClick={() => onDone({})}>
          Cancel
        </button>
      </div>
    </div>
  );
}

export function MasterEditor({ list, rows, bases, drivers, trailers, initialReview }: Props) {
  const [q, setQ] = useState("");
  const [review, setReview] = useState(initialReview);
  const [showHidden, setShowHidden] = useState(false);
  const [open, setOpen] = useState<{ id: string; mode: "edit" | "merge" } | null>(null);
  const [flash, setFlash] = useState<MasterState>({});
  const [pending, start] = useTransition();

  const baseName = (id?: string | null) => bases.find((b) => b.id === id)?.label ?? "";
  const toReview = rows.filter((r) => r.added_by_staff);
  const shown = useMemo(() => {
    const t = q.trim().toUpperCase();
    const squashed = t.replace(/[^A-Z0-9]/g, "");
    return rows.filter(
      (r) =>
        (!review || r.added_by_staff) &&
        (showHidden || r.active || r.added_by_staff) &&
        (!t || r.name.toUpperCase().includes(t) || (squashed && r.name.toUpperCase().replace(/[^A-Z0-9]/g, "").includes(squashed))),
    );
  }, [rows, q, review, showHidden]);
  const options = (except: string): Option[] => rows.filter((r) => r.id !== except && r.active).map((r) => ({ id: r.id, label: r.name }));

  const run = (fn: () => Promise<MasterState>) =>
    start(async () => {
      setFlash(await fn());
    });

  return (
    <>
      <AddForm list={list} bases={bases} drivers={drivers} trailers={trailers} />

      <div className="mt-6 flex flex-wrap items-end gap-3">
        <div className="min-w-48 flex-1">
          <label className="label" htmlFor="master-q">
            Search {list.title.toLowerCase()}
          </label>
          <input id="master-q" className="input" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <label className="flex min-h-12 items-center gap-2 text-sm">
          <input type="checkbox" className="size-5" checked={review} onChange={(e) => setReview(e.target.checked)} />
          Only added by staff ({toReview.length})
        </label>
        <label className="flex min-h-12 items-center gap-2 text-sm">
          <input type="checkbox" className="size-5" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} />
          Show hidden
        </label>
      </div>

      {review && toReview.length > 1 && (
        <button
          type="button"
          className="btn-secondary mt-3"
          disabled={pending}
          onClick={() => {
            if (confirm(`Mark all ${toReview.length} as checked? Only do this after merging any duplicates.`))
              run(() => markReviewed(list.kind, toReview.map((r) => r.id)));
          }}
        >
          Mark all {toReview.length} as checked
        </button>
      )}

      <div className="mt-3" aria-live="polite">
        <Message state={flash} />
      </div>

      {!shown.length ? (
        <p className="mt-4 text-sm text-slate-500">
          {review ? `Nothing to check. Staff haven't added any new ${list.title.toLowerCase()}. 👍` : "Nothing found."}
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
          {shown.map((r) => {
            const dupes = likelyDuplicates(
              r.name,
              rows.filter((o) => o.id !== r.id && o.active && !differentGpsUnits(o, r)),
            );
            const isOpen = open?.id === r.id;
            return (
              <li key={r.id} className="p-3" aria-label={r.name}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <span className={`font-semibold ${r.active ? "" : "text-slate-400 line-through"}`}>{r.name}</span>
                    <span className="ml-2 inline-flex flex-wrap gap-1 align-middle">
                      {r.added_by_staff && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">Added by staff</span>}
                      {r.first_name_only && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">First name only</span>}
                      {!r.active && <span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs font-medium text-slate-700">Hidden</span>}
                      {r.ownership === "hired" && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700">Hired</span>}
                      {list.kind === "truck" && !r.wialon_unit_id && (
                        <span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs font-semibold text-slate-700">No GPS</span>
                      )}
                    </span>
                    <span className="block text-xs text-slate-500">
                      {[
                        baseName(r.base_id),
                        r.type && list.kind === "truck" ? r.type.replace("_", " ") : r.type,
                        r.wialon_unit_id ? `GPS unit ${r.wialon_unit_id}` : null,
                        r.usual_driver_id ? `Usually ${drivers.find((d) => d.id === r.usual_driver_id)?.label ?? "?"}` : null,
                        r.phone,
                        r.default_unit_type ? `Counted in ${r.default_unit_type}` : null,
                        list.kind === "client" && r.free_hours != null && Number(r.free_hours) !== 3 ? `${Number(r.free_hours)} h free` : null,
                        `Added ${formatDate(r.created_at)}`,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                    {dupes.length > 0 && (
                      <span className="mt-1 block text-sm text-amber-800">
                        Looks like: {dupes.map((d) => d.name).join(", ")}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {r.added_by_staff && (
                      <button type="button" className="btn-secondary min-h-10 py-1.5 text-sm" disabled={pending} onClick={() => run(() => markReviewed(list.kind, [r.id]))}>
                        ✓ Correct
                      </button>
                    )}
                    <button type="button" className="btn-secondary min-h-10 py-1.5 text-sm" onClick={() => setOpen(isOpen && open.mode === "edit" ? null : { id: r.id, mode: "edit" })}>
                      Edit
                    </button>
                    <button type="button" className="btn-secondary min-h-10 py-1.5 text-sm" onClick={() => setOpen(isOpen && open.mode === "merge" ? null : { id: r.id, mode: "merge" })}>
                      Merge…
                    </button>
                    <button
                      type="button"
                      className="btn-secondary min-h-10 py-1.5 text-sm"
                      disabled={pending}
                      onClick={() => run(() => setActive(list.kind, r.id, !r.active))}
                    >
                      {r.active ? "Hide" : "Show"}
                    </button>
                  </div>
                </div>
                {isOpen && open.mode === "edit" && (
                  <EditForm list={list} row={r} bases={bases} drivers={drivers} trailers={trailers} onDone={() => setOpen(null)} />
                )}
                {isOpen && open.mode === "merge" && (
                  <MergeBox
                    list={list}
                    row={r}
                    others={options(r.id)}
                    suggestions={dupes}
                    onDone={(s) => {
                      setOpen(null);
                      setFlash(s);
                    }}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
