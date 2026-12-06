"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Combobox, type ComboOption } from "@/components/combobox";
import {
  buildPayload,
  emptyJob,
  emptyLine,
  type BusyEntry,
  type JobDraft,
  type LineDraft,
  type MasterData,
  type MasterKind,
  type Option,
  type SaveError,
} from "@/lib/allocation";
import { formatDate, formatDateTime } from "@/lib/dates";
import { ReportPanel } from "@/components/report-panel";
import { addMaster, saveAllocations } from "./actions";

type Props = {
  date: string;
  today: string;
  minDate?: string;
  maxDate?: string;
  base: string;
  bases: Option[];
  canPickBase: boolean;
  master: MasterData;
  initialJobs: JobDraft[];
  busy: BusyEntry[];
  defaultStatusId: string | null;
};

type AddDialog = {
  kind: MasterKind;
  text: string;
  warning: string | null;
  suggestions: Option[];
  apply: (id: string) => void;
};

const KIND_LIST: Record<MasterKind, keyof MasterData> = {
  truck: "trucks",
  trailer: "trailers",
  driver: "drivers",
  client: "clients",
  place: "places",
  cargo_type: "cargoTypes",
};

const FLASH_KEY = "alloc-flash";

export function AllocationForm(props: Props) {
  const { date, base, master: initialMaster, initialJobs, busy, defaultStatusId } = props;
  const router = useRouter();
  const draftKey = `alloc-draft:${base}:${date}`;
  const initialJson = useMemo(() => JSON.stringify(initialJobs), [initialJobs]);

  const [master, setMaster] = useState(initialMaster);
  const [jobs, setJobs] = useState<JobDraft[]>(() => (initialJobs.length ? initialJobs : [emptyJob(defaultStatusId)]));
  const [errors, setErrors] = useState<Record<string, SaveError>>({});
  const [general, setGeneral] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ at: number; jobs: JobDraft[] } | null>(null);
  const [dialog, setDialog] = useState<AddDialog | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // trucks the dispatcher agreed to move here ("Change of plan? … Move it?")
  const [moves, setMoves] = useState<string[]>([]);
  // truck picked that is already on another job in this list: ask before moving it
  const [pending, setPending] = useState<{ lineKey: string; truckId: string; from: Used; message: string } | null>(null);
  const dirty = useRef(false);

  // ---- draft kept on the phone if the network drops -------------------------
  // Browser storage only exists after the page has loaded, so it is read in an effect.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    try {
      const f = sessionStorage.getItem(FLASH_KEY);
      if (f) {
        sessionStorage.removeItem(FLASH_KEY);
        setFlash(f);
      }
      const raw = localStorage.getItem(draftKey);
      if (raw) {
        const d = JSON.parse(raw) as { at: number; jobs: JobDraft[] };
        // offer the draft only if it differs from what is saved
        if (JSON.stringify(d.jobs) !== initialJson) setDraft(d);
        else localStorage.removeItem(draftKey);
      }
    } catch {
      /* storage unavailable */
    }
  }, [draftKey, initialJson]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const latest = useRef(jobs);
  const writeDraft = useCallback(() => {
    if (!dirty.current) return;
    try {
      localStorage.setItem(draftKey, JSON.stringify({ at: Date.now(), jobs: latest.current }));
    } catch {
      /* storage full / unavailable */
    }
  }, [draftKey]);

  useEffect(() => {
    latest.current = jobs;
    const t = setTimeout(writeDraft, 400);
    return () => clearTimeout(t);
  }, [jobs, writeDraft]);

  useEffect(() => {
    const leave = (e: BeforeUnloadEvent) => {
      if (!dirty.current) return;
      writeDraft(); // keep the latest typing even if the debounce hasn't fired
      e.preventDefault();
    };
    window.addEventListener("beforeunload", leave);
    window.addEventListener("pagehide", writeDraft);
    return () => {
      window.removeEventListener("beforeunload", leave);
      window.removeEventListener("pagehide", writeDraft);
    };
  }, [writeDraft]);

  function update(fn: (jobs: JobDraft[]) => JobDraft[]) {
    dirty.current = true;
    setFlash(null);
    setJobs(fn);
  }
  const patchJob = (key: string, patch: Partial<JobDraft>) =>
    update((js) => js.map((j) => (j.key === key ? { ...j, ...patch } : j)));
  const patchLine = (jobKey: string, lineKey: string, patch: Partial<LineDraft>) =>
    update((js) =>
      js.map((j) => (j.key === jobKey ? { ...j, trucks: j.trucks.map((l) => (l.key === lineKey ? { ...l, ...patch } : l)) } : j)),
    );
  const clearError = (...keys: string[]) =>
    setErrors((e) => {
      const n = { ...e };
      keys.forEach((k) => delete n[k]);
      return n;
    });

  // ---- hints: who already has this truck / driver / trailer today -----------
  const label = (list: Option[], id: string | null) => (id ? list.find((o) => o.id === id)?.label : undefined);
  const jobTitle = (j: JobDraft, i: number) =>
    label(master.clients, j.client_id) ?? label(master.jobTypes, j.job_type_id) ?? `job ${i + 1}`;

  type Used = { jobKey: string; lineKey: string; label: string };
  const usedHere = useMemo(() => {
    const m = { truck: new Map<string, Used>(), driver: new Map<string, Used>(), trailer: new Map<string, Used>() };
    jobs.forEach((j, i) => {
      if (j.removed) return;
      const to = label(master.places, j.to_place_id);
      const where = `${jobTitle(j, i)}${to ? ` → ${to}` : ""}`;
      j.trucks.forEach((l) => {
        const u = { jobKey: j.key, lineKey: l.key, label: where };
        if (l.truck_id) m.truck.set(l.truck_id, u);
        if (l.driver_id) m.driver.set(l.driver_id, u);
        if (l.trailer_id) m.trailer.set(l.trailer_id, u);
      });
    });
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobs, master]);

  const busyBy = useMemo(() => {
    const m = { truck: new Map<string, string>(), driver: new Map<string, string>(), trailer: new Map<string, string>() };
    for (const b of busy) {
      m.truck.set(b.truck_id, b.label);
      if (b.driver_id) m.driver.set(b.driver_id, b.label);
      if (b.trailer_id) m.trailer.set(b.trailer_id, b.label);
    }
    return m;
  }, [busy]);

  const baseName = (id: string | null) => props.bases.find((b) => b.id === id)?.label;

  function optionsFor(kind: "truck" | "driver" | "trailer", lineKey: string): ComboOption[] {
    const list = kind === "truck" ? master.trucks : kind === "driver" ? master.drivers : master.trailers;
    return list.map((o) => {
      const here = usedHere[kind].get(o.id);
      const hereOther = here && here.lineKey !== lineKey ? `On ${here.label} (this list)` : undefined;
      const elsewhere = busyBy[kind].get(o.id);
      let hint = hereOther ?? (elsewhere ? `On ${elsewhere}` : undefined);
      if (!hint && kind === "truck") {
        const t = o as MasterData["trucks"][number];
        if (t.base_id && t.base_id !== base) hint = `${baseName(t.base_id)} truck`;
      }
      if (!hint && kind === "driver" && (o as MasterData["drivers"][number]).first_name_only) hint = "First name only";
      return { id: o.id, label: o.label, hint, warn: !!(hereOther || elsewhere) };
    });
  }

  // ---- adding new master data ------------------------------------------------
  async function requestAdd(kind: MasterKind, text: string, apply: (id: string) => void, confirmed = false) {
    setNotice(null);
    const res = await addMaster(kind, text, confirmed);
    if (res.ok) {
      const list = KIND_LIST[kind];
      setMaster((m) =>
        m[list].some((o) => o.id === res.item.id) ? m : { ...m, [list]: [...m[list], res.item].sort((a, b) => a.label.localeCompare(b.label)) },
      );
      apply(res.item.id);
      setDialog(null);
      if (!res.existed) setNotice(`Added “${res.item.label}”. The admin will review it.`);
    } else if ("confirm" in res) {
      setDialog({ kind, text, warning: res.confirm.warning, suggestions: res.confirm.suggestions, apply });
    } else {
      setNotice(res.error);
      setDialog(null);
    }
  }

  function pickTruck(job: JobDraft, line: LineDraft, truckId: string | null) {
    const t = master.trucks.find((x) => x.id === truckId);
    const other = truckId ? usedHere.truck.get(truckId) : undefined;
    if (t && other && other.lineKey !== line.key) {
      setPending({
        lineKey: line.key,
        truckId: t.id,
        from: other,
        message: `Change of plan? ${t.label} is already on ${other.label}. Move it?`,
      });
      return;
    }
    setPending(null);
    patchLine(job.key, line.key, {
      truck_id: truckId,
      // picking a truck fills its usual trailer and driver (still editable)
      trailer_id: line.trailer_id ?? t?.usual_trailer_id ?? null,
      driver_id: line.driver_id ?? t?.usual_driver_id ?? null,
    });
    clearError(`${line.key}:truck`, `${line.key}:driver`, `${line.key}:trailer`);
  }

  function confirmPendingMove(job: JobDraft, line: LineDraft) {
    if (!pending) return;
    const { from, truckId } = pending;
    const fromLine = jobs.find((j) => j.key === from.jobKey)?.trucks.find((l) => l.key === from.lineKey);
    setPending(null);
    update((js) =>
      js.map((j) => {
        let trucks = j.trucks;
        // the old line is dropped (the server keeps it as 'replaced' history)
        if (j.key === from.jobKey) trucks = trucks.filter((l) => l.key !== from.lineKey);
        if (j.key === job.key)
          trucks = trucks.map((l) =>
            l.key === line.key
              ? {
                  ...l,
                  truck_id: truckId,
                  // the driver and trailer move with the truck
                  driver_id: l.driver_id ?? fromLine?.driver_id ?? null,
                  trailer_id: l.trailer_id ?? fromLine?.trailer_id ?? null,
                }
              : l,
          );
        return { ...j, trucks };
      }),
    );
  }

  // ---- save ------------------------------------------------------------------
  async function save(confirmMoves: string[] = moves) {
    setSaving(true);
    setGeneral([]);
    setNotice(null);
    writeDraft(); // if the network drops, the work is still on the phone
    const sent = jobs.filter((j) => j.id || !j.removed);
    const payload = buildPayload(date, base, jobs, confirmMoves);
    let res;
    try {
      res = await saveAllocations(payload);
    } catch {
      setSaving(false);
      setGeneral(["No network — your changes are kept on this phone. Try Save again when you have signal."]);
      return;
    }
    setSaving(false);
    if (res.ok) {
      dirty.current = false;
      try {
        localStorage.removeItem(draftKey);
        const trucks = sent.filter((j) => !j.removed).reduce((n, j) => n + j.trucks.length, 0);
        sessionStorage.setItem(
          FLASH_KEY,
          `Saved ✓ ${res.job_ids.filter(Boolean).length} job(s), ${trucks} truck(s)` +
            (res.replaced ? ` · ${res.replaced} change(s) of plan recorded` : ""),
        );
      } catch {
        /* ignore */
      }
      setErrors({});
      router.refresh();
      return;
    }
    const map: Record<string, SaveError> = {};
    const loose: string[] = [];
    for (const e of res.errors) {
      const j = e.job !== undefined ? sent[e.job] : undefined;
      const l = j && e.row !== undefined ? j.trucks[e.row] : undefined;
      if (l && e.field) map[`${l.key}:${e.field}`] = e;
      else if (j && e.field === "job_type") map[`${j.key}:job_type`] = e;
      else if (j) map[`${j.key}:job`] = e;
      else loose.push(e.message);
    }
    setErrors(map);
    setGeneral(loose.length ? loose : [`Please fix ${res.errors.length} problem(s) below.`]);
  }

  const activeJobs = jobs.filter((j) => !j.removed);
  const truckCount = activeJobs.reduce((n, j) => n + j.trucks.filter((l) => l.truck_id).length, 0);

  const notAllocated = useMemo(
    () =>
      master.trucks
        .filter((t) => t.base_id === base && !usedHere.truck.has(t.id) && !busyBy.truck.has(t.id))
        .map((t) => t.label),
    [master.trucks, base, usedHere, busyBy],
  );

  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-4 pt-4 pb-32">
      <div className="flex flex-wrap items-end gap-3">
        <h1 className="mr-auto text-xl font-bold">Allocation</h1>
        <div>
          <label className="label" htmlFor="alloc-date">
            Date
          </label>
          <input
            id="alloc-date"
            type="date"
            className="input py-2"
            value={date}
            min={props.minDate}
            max={props.maxDate}
            onChange={(e) => e.target.value && router.push(`/allocation?date=${e.target.value}&base=${base}`)}
          />
        </div>
        {props.canPickBase && (
          <div>
            <label className="label" htmlFor="alloc-base">
              Base
            </label>
            <select
              id="alloc-base"
              className="input py-2"
              value={base}
              onChange={(e) => router.push(`/allocation?date=${date}&base=${e.target.value}`)}
            >
              {props.bases.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      <p className="mt-1 text-sm text-slate-600">
        {formatDate(date)}
        {date === props.today ? " (today)" : ""} · {baseName(base)} · {activeJobs.length} job(s), {truckCount} truck(s)
      </p>

      {flash && <p className="mt-3 rounded-lg bg-green-50 px-3 py-2 text-sm font-medium text-green-800">{flash}</p>}
      {draft && (
        <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          You have unsaved changes from {formatDateTime(new Date(draft.at))}.
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              className="btn-secondary min-h-10 py-2"
              onClick={() => {
                dirty.current = true;
                setJobs(draft.jobs);
                setDraft(null);
              }}
            >
              Restore them
            </button>
            <button
              type="button"
              className="btn-secondary min-h-10 py-2"
              onClick={() => {
                localStorage.removeItem(draftKey);
                setDraft(null);
              }}
            >
              Discard
            </button>
          </div>
        </div>
      )}
      {general.length > 0 && (
        <div role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
          {general.map((g) => (
            <p key={g}>{g}</p>
          ))}
        </div>
      )}
      {notice && <p className="mt-3 rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-700">{notice}</p>}

      <div className="mt-4 space-y-4">
        {jobs.map((job, ji) =>
          job.removed ? (
            job.id ? (
              <div key={job.key} className="card flex items-center justify-between text-sm text-slate-500">
                <span>
                  Job {ji + 1} ({jobTitle(job, ji)}) will be <b>cancelled</b> when you save.
                </span>
                <button type="button" className="font-semibold text-brand-700" onClick={() => patchJob(job.key, { removed: false })}>
                  Undo
                </button>
              </div>
            ) : null
          ) : (
            <section key={job.key} className="card space-y-3" aria-label={`Job ${ji + 1}`}>
              <div className="flex items-center justify-between">
                <h2 className="font-semibold">
                  Job {ji + 1}
                  {job.client_id ? ` · ${label(master.clients, job.client_id)}` : ""}
                </h2>
                <button
                  type="button"
                  className="text-sm text-red-700"
                  onClick={() =>
                    job.id ? patchJob(job.key, { removed: true }) : update((js) => js.filter((j) => j.key !== job.key))
                  }
                >
                  Remove job
                </button>
              </div>
              {errors[`${job.key}:job`] && <p className="text-sm text-red-700">{errors[`${job.key}:job`].message}</p>}
              <div className="grid gap-3 sm:grid-cols-2">
                <Combobox
                  label="Job type"
                  options={master.jobTypes}
                  value={job.job_type_id}
                  error={errors[`${job.key}:job_type`]?.message}
                  onChange={(id) => {
                    patchJob(job.key, { job_type_id: id });
                    clearError(`${job.key}:job_type`);
                  }}
                />
                <Combobox
                  label="Status"
                  options={master.statuses}
                  value={job.status_id}
                  onChange={(id) => patchJob(job.key, { status_id: id })}
                />
                <Combobox
                  label="Client"
                  options={master.clients}
                  value={job.client_id}
                  onChange={(id) => patchJob(job.key, { client_id: id })}
                  onAdd={(t) => requestAdd("client", t, (id) => patchJob(job.key, { client_id: id }))}
                />
                <div>
                  <label className="label" htmlFor={`${job.key}-vessel`}>
                    Vessel
                  </label>
                  <input
                    id={`${job.key}-vessel`}
                    className="input"
                    value={job.vessel}
                    autoCapitalize="characters"
                    onChange={(e) => patchJob(job.key, { vessel: e.target.value })}
                  />
                </div>
                <Combobox
                  label="Cargo"
                  options={master.cargoTypes}
                  value={job.cargo_type_id}
                  onChange={(id) => patchJob(job.key, { cargo_type_id: id })}
                  onAdd={(t) => requestAdd("cargo_type", t, (id) => patchJob(job.key, { cargo_type_id: id }))}
                />
                <div className="hidden sm:block" />
                <Combobox
                  label="From"
                  options={master.places}
                  value={job.from_place_id}
                  onChange={(id) => patchJob(job.key, { from_place_id: id })}
                  onAdd={(t) => requestAdd("place", t, (id) => patchJob(job.key, { from_place_id: id }))}
                />
                <Combobox
                  label="To"
                  options={master.places}
                  value={job.to_place_id}
                  onChange={(id) => patchJob(job.key, { to_place_id: id })}
                  onAdd={(t) => requestAdd("place", t, (id) => patchJob(job.key, { to_place_id: id }))}
                />
                <div className="sm:col-span-2">
                  <label className="label" htmlFor={`${job.key}-note`}>
                    Job note
                  </label>
                  <input
                    id={`${job.key}-note`}
                    className="input"
                    value={job.note}
                    onChange={(e) => patchJob(job.key, { note: e.target.value })}
                  />
                </div>
              </div>

              <h3 className="pt-2 text-sm font-semibold tracking-wide text-slate-500 uppercase">
                Trucks on this job ({job.trucks.length})
              </h3>
              <ol className="space-y-3">
                {job.trucks.map((line, li) => {
                  const truckErr = errors[`${line.key}:truck`];
                  return (
                    <li key={line.key} className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                      <div className="mb-2 flex items-center justify-between text-sm">
                        <span className="font-semibold text-slate-600">Truck {li + 1}</span>
                        <button
                          type="button"
                          className="text-red-700"
                          aria-label={`Remove truck ${li + 1}`}
                          onClick={() =>
                            update((js) =>
                              js.map((j) => (j.key === job.key ? { ...j, trucks: j.trucks.filter((l) => l.key !== line.key) } : j)),
                            )
                          }
                        >
                          Remove
                        </button>
                      </div>
                      <div className="grid gap-3 sm:grid-cols-3">
                        <Combobox
                          label="Truck"
                          compact
                          options={optionsFor("truck", line.key)}
                          value={line.truck_id}
                          error={truckErr && !truckErr.can_move ? truckErr.message : undefined}
                          onChange={(id) => pickTruck(job, line, id)}
                          onAdd={(t) =>
                            requestAdd("truck", t, (id) => pickTruck(job, line, id))
                          }
                        />
                        <Combobox
                          label="Trailer"
                          compact
                          options={optionsFor("trailer", line.key)}
                          value={line.trailer_id}
                          error={errors[`${line.key}:trailer`]?.message}
                          onChange={(id) => {
                            patchLine(job.key, line.key, { trailer_id: id });
                            clearError(`${line.key}:trailer`);
                          }}
                          onAdd={(t) => requestAdd("trailer", t, (id) => patchLine(job.key, line.key, { trailer_id: id }))}
                        />
                        <Combobox
                          label="Driver"
                          options={optionsFor("driver", line.key)}
                          value={line.driver_id}
                          error={errors[`${line.key}:driver`]?.message}
                          onChange={(id) => {
                            patchLine(job.key, line.key, { driver_id: id });
                            clearError(`${line.key}:driver`);
                          }}
                          onAdd={(t) => requestAdd("driver", t, (id) => patchLine(job.key, line.key, { driver_id: id }))}
                        />
                        <div className="sm:col-span-3">
                          <label className="label" htmlFor={`${line.key}-remarks`}>
                            Remarks
                          </label>
                          <input
                            id={`${line.key}-remarks`}
                            className="input"
                            value={line.remarks}
                            onChange={(e) => patchLine(job.key, line.key, { remarks: e.target.value })}
                          />
                        </div>
                      </div>
                      {pending?.lineKey === line.key && (
                        <div role="alert" className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                          <p>{pending.message}</p>
                          <div className="mt-2 flex gap-2">
                            <button type="button" className="btn-primary min-h-10 py-2" onClick={() => confirmPendingMove(job, line)}>
                              Yes, move it here
                            </button>
                            <button type="button" className="btn-secondary min-h-10 py-2" onClick={() => setPending(null)}>
                              No
                            </button>
                          </div>
                        </div>
                      )}
                      {truckErr?.can_move && (
                        <div role="alert" className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                          <p>{truckErr.message}</p>
                          <div className="mt-2 flex gap-2">
                            <button
                              type="button"
                              className="btn-primary min-h-10 py-2"
                              disabled={saving}
                              onClick={() => {
                                const m = [...new Set([...moves, truckErr.truck_id!])];
                                setMoves(m);
                                save(m);
                              }}
                            >
                              Yes, move it here
                            </button>
                            <button
                              type="button"
                              className="btn-secondary min-h-10 py-2"
                              onClick={() => pickTruck(job, { ...line, trailer_id: null, driver_id: null }, null)}
                            >
                              No, pick another truck
                            </button>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ol>
              <button
                type="button"
                className="btn-secondary w-full"
                onClick={() => update((js) => js.map((j) => (j.key === job.key ? { ...j, trucks: [...j.trucks, emptyLine()] } : j)))}
              >
                + Add truck to this job
              </button>
            </section>
          ),
        )}
      </div>

      <button type="button" className="btn-secondary mt-4 w-full border-dashed" onClick={() => update((js) => [...js, emptyJob(defaultStatusId)])}>
        + Add new job
      </button>

      {notAllocated.length > 0 && (
        <details className="card mt-4">
          <summary className="cursor-pointer font-semibold">
            {baseName(base)} trucks not allocated ({notAllocated.length})
          </summary>
          <p className="mt-2 text-sm leading-relaxed text-slate-700">{notAllocated.join(", ")}</p>
        </details>
      )}

      <ReportPanel
        kind="allocation"
        date={date}
        base={base}
        dirty={JSON.stringify(jobs) !== initialJson}
        // after a save, bring the report panel into view
        highlight={flash?.startsWith("Saved") ? 1 : 0}
      />

      <div className="fixed inset-x-0 bottom-0 z-10 border-t border-slate-200 bg-white/95 px-4 py-3 backdrop-blur">
        <div className="mx-auto flex max-w-3xl items-center gap-3">
          <span className="text-sm text-slate-600">
            {activeJobs.length} job(s) · {truckCount} truck(s)
          </span>
          <button type="button" className="btn-primary ml-auto min-w-40" disabled={saving} onClick={() => save()}>
            {saving ? "Saving…" : "Save allocation"}
          </button>
        </div>
      </div>

      {dialog && (
        <div className="fixed inset-0 z-30 flex items-end justify-center bg-black/40 p-4 sm:items-center" role="dialog" aria-modal="true">
          <div className="w-full max-w-md rounded-xl bg-white p-4 shadow-xl">
            <h2 className="font-semibold">
              {dialog.kind === "truck" || dialog.kind === "trailer"
                ? `${dialog.text.toUpperCase().replace(/[^A-Z0-9]/g, "")} isn't in the fleet`
                : `Add “${dialog.text}”?`}
            </h2>
            {dialog.warning && <p className="mt-2 text-sm text-amber-800">{dialog.warning}</p>}
            {dialog.suggestions.length > 0 && <p className="mt-3 text-sm text-slate-600">Did you mean:</p>}
            <div className="mt-2 flex flex-col gap-2">
              {dialog.suggestions.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className="btn-primary"
                  onClick={() => {
                    dialog.apply(s.id);
                    setDialog(null);
                  }}
                >
                  Use {s.label}
                </button>
              ))}
              <button
                type="button"
                className="btn-secondary"
                onClick={() => requestAdd(dialog.kind, dialog.text, dialog.apply, true)}
              >
                {dialog.kind === "truck" || dialog.kind === "trailer"
                  ? `Add ${dialog.text.toUpperCase().replace(/[^A-Z0-9]/g, "")} as a new ${dialog.kind}`
                  : `Add “${dialog.text}” anyway`}
              </button>
              <button type="button" className="py-2 text-sm text-slate-500" onClick={() => setDialog(null)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
