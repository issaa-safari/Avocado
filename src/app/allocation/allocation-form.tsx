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
import { formatDateTime } from "@/lib/dates";
import { ReasonPicker } from "@/components/reason-picker";
import { CHANGE_REASONS, changesNeedingReason, countText, reasonProblems, type PendingChange, type Reasons } from "@/lib/allocation-changes";
import { addMaster, saveAllocations, setUsualCrew, truckCrew } from "./actions";
import { StillOutDialog } from "./still-out";
import type { StillOutAnswer, StillOutAsk } from "@/lib/progress";
import { JobCargo } from "./job-cargo";
import { NoGps } from "@/components/no-gps";
import { GpsLine } from "@/components/gps";
import type { GpsInfo } from "@/lib/gps";

type Props = {
  date: string;
  /** "day" or a shift's allocation */
  slot: string;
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
  cancelledId: string | null;
  /** amending a saved allocation: go back to the saved view without saving */
  onCancel?: () => void;
  /** offered when the day is empty: copy the day before */
  copyFrom?: { label: string; jobs: JobDraft[] };
  gps?: Record<string, GpsInfo>;
};

type AddDialog = {
  kind: MasterKind;
  text: string;
  warning: string | null;
  suggestions: Option[];
  apply: (id: string) => void;
};

const KIND_LIST: Record<MasterKind, "trucks" | "trailers" | "drivers" | "clients" | "places" | "cargoTypes"> = {
  truck: "trucks",
  trailer: "trailers",
  driver: "drivers",
  client: "clients",
  place: "places",
  cargo_type: "cargoTypes",
};

export const FLASH_KEY = "alloc-flash";

export function AllocationForm(props: Props) {
  const { date, base, master: initialMaster, initialJobs, busy, defaultStatusId } = props;
  const router = useRouter();
  const draftKey = `alloc-draft:${base}:${date}${props.slot === "day" ? "" : `:${props.slot}`}`;
  const initialJson = useMemo(() => JSON.stringify(initialJobs), [initialJobs]);

  const [master, setMaster] = useState(initialMaster);
  const [jobs, setJobs] = useState<JobDraft[]>(() => (initialJobs.length ? initialJobs : [emptyJob(defaultStatusId)]));
  const [errors, setErrors] = useState<Record<string, SaveError>>({});
  const [general, setGeneral] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  // changes to the saved allocation that need a reason, asked before saving
  const [asking, setAsking] = useState<{ changes: PendingChange[]; moves: string[] } | null>(null);
  const [reasons, setReasons] = useState<Reasons>({});
  const [reasonErrors, setReasonErrors] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState<{ at: number; jobs: JobDraft[] } | null>(null);
  const [dialog, setDialog] = useState<AddDialog | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // trucks the dispatcher agreed to move here ("Change of plan? … Move it?")
  const [moves, setMoves] = useState<string[]>([]);
  // Stage 2B: trucks still out from an earlier day, asked about when saving
  const [stillOut, setStillOut] = useState<{ asks: StillOutAsk[]; moves: string[]; reasons: Record<string, { reason: string; note: string }> } | null>(null);
  // truck picked that is already on another job in this list: ask before moving it
  const [pending, setPending] = useState<{ lineKey: string; truckId: string; from: Used; message: string } | null>(null);
  const dirty = useRef(false);

  // ---- draft kept on the phone if the network drops -------------------------
  // Browser storage only exists after the page has loaded, so it is read in an effect.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    try {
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
    setJobs(fn);
  }
  // a truck's own status: any but Cancelled (to take a truck off, remove it)
  const truckStatuses = master.statuses.filter((s) => s.id !== props.cancelledId);
  const jobStatus = (j: JobDraft) => master.statuses.find((s) => s.id === j.status_id)?.label;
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

  // "To": the places linked to the cargo owner's sites come first
  const toOptions = (clientId: string | null): ComboOption[] => {
    if (!clientId || !master.sites?.length) return master.places;
    const ownerPlaces = new Set(master.sites.filter((x) => x.client_ids.includes(clientId)).flatMap((x) => x.place_ids));
    if (!ownerPlaces.size) return master.places;
    const who = label(master.clients, clientId);
    return [
      ...master.places.filter((p) => ownerPlaces.has(p.id)).map((p) => ({ ...p, hint: `${who} site` })),
      ...master.places.filter((p) => !ownerPlaces.has(p.id)),
    ];
  };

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
    // no usual driver / trailer saved: suggest those of the truck's latest Ethos trip (staff confirm)
    if (t && ((!line.driver_id && !t.usual_driver_id) || (!line.trailer_id && !t.usual_trailer_id))) suggestCrew(job.key, line.key, t.id);
  }

  async function suggestCrew(jobKey: string, lineKey: string, truckId: string) {
    let s;
    try {
      s = (await truckCrew([truckId]))[0];
    } catch {
      return;
    }
    if (!s || (s.driver_from !== "ethos" && s.trailer_from !== "ethos")) return;
    update((js) =>
      js.map((j) =>
        j.key !== jobKey
          ? j
          : {
              ...j,
              trucks: j.trucks.map((l) => {
                if (l.key !== lineKey || l.truck_id !== truckId) return l;
                const driver = !l.driver_id && s.driver_from === "ethos" ? s.driver_id : null;
                const trailer = !l.trailer_id && s.trailer_from === "ethos" ? s.trailer_id : null;
                if (!driver && !trailer) return l;
                return {
                  ...l,
                  driver_id: l.driver_id ?? driver,
                  trailer_id: l.trailer_id ?? trailer,
                  crew: { driver: !!driver, trailer: !!trailer, trip: s.trip_name, day: s.trip_date },
                };
              }),
            },
      ),
    );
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
  function cancelChanges() {
    dirty.current = false;
    try {
      localStorage.removeItem(draftKey);
    } catch {
      /* ignore */
    }
    props.onCancel?.();
  }

  /** Save, first asking why for any change to the saved allocation that needs a reason. */
  function save(confirmMoves: string[] = moves, given: Reasons = reasons) {
    // "Client not known" needs who gave the instruction and the route
    const unknown: Record<string, SaveError> = {};
    jobs.forEach((j) => {
      if (j.removed || j.client_id || !j.details?.client_unknown) return;
      if (j.details.instruction_by.trim().length < 2 || !j.from_place_id || !j.to_place_id)
        unknown[`${j.key}:client`] = { code: "client_unknown", message: "Client not known: say who gave the instruction, and choose From and To." };
    });
    if (Object.keys(unknown).length) {
      setErrors((e) => ({ ...e, ...unknown }));
      setGeneral(["Please fix the problems below."]);
      return;
    }
    const changes = changesNeedingReason(initialJobs, jobs, master, props.cancelledId);
    const problems = reasonProblems(changes, given);
    if (Object.keys(problems).length) {
      setAsking({ changes, moves: confirmMoves });
      return;
    }
    setAsking(null);
    const sendReasons = Object.fromEntries(changes.map((c) => [c.key, given[c.key]]));
    return send(confirmMoves, sendReasons as Record<string, { reason: string; note: string }>);
  }

  async function send(confirmMoves: string[], sendReasons: Record<string, { reason: string; note: string }>, stillOutAnswers?: Record<string, StillOutAnswer>) {
    setSaving(true);
    setGeneral([]);
    setNotice(null);
    writeDraft(); // if the network drops, the work is still on the phone
    const sent = jobs.filter((j) => j.id || !j.removed);
    const payload = buildPayload(date, base, jobs, confirmMoves, sendReasons, props.slot, stillOutAnswers);
    let res;
    try {
      res = await saveAllocations(payload);
    } catch {
      setSaving(false);
      setGeneral(["No network — your changes are kept on this phone. Try Save again when you have signal."]);
      return;
    }
    if (res.ok) {
      // "Save as usual" ticks: only fills a truck's usual driver / trailer where none is saved
      const usual = sent.filter((j) => !j.removed).flatMap((j) => j.trucks).filter((l) => l.save_usual && l.truck_id);
      await Promise.all(usual.map((l) => setUsualCrew(l.truck_id!, l.driver_id, l.trailer_id).catch(() => null)));
    }
    setSaving(false);
    if (res.ok) {
      dirty.current = false;
      try {
        localStorage.removeItem(draftKey);
        const trucks = sent.filter((j) => !j.removed).reduce((n, j) => n + j.trucks.length, 0);
        sessionStorage.setItem(
          FLASH_KEY,
          `Saved ✓ ${countText(res.job_ids.filter(Boolean).length, "job")}, ${countText(trucks, "truck")}` +
            (res.replaced ? ` · ${countText(res.replaced, "change")} of plan recorded` : ""),
        );
      } catch {
        /* ignore */
      }
      setErrors({});
      router.refresh();
      return;
    }
    // trucks still out from an earlier day: back in yard, or moved to this job?
    if (res.still_out?.length) {
      setStillOut({ asks: res.still_out, moves: confirmMoves, reasons: sendReasons });
      return;
    }
    // the server asks for a reason we didn't have (e.g. someone else saved meanwhile)
    const missing = res.errors.filter((e) => e.field === "reason" && e.key);
    if (missing.length) {
      setAsking({ changes: missing.map((e) => ({ key: e.key!, text: e.message.replace(/^.*?: /, "").replace(/\.$/, "") })), moves: confirmMoves });
      setReasonErrors(Object.fromEntries(missing.map((e) => [e.key!, e.message])));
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
    <div>
      {props.onCancel && (
        <div className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-brand-100 bg-brand-50 px-3 py-2 text-sm text-brand-900">
          <span>Changing the saved allocation. Changes to trucks, drivers and trailers ask for a reason.</span>
          <button type="button" className="shrink-0 font-semibold text-brand-700" onClick={cancelChanges}>
            Cancel changes
          </button>
        </div>
      )}
      {props.copyFrom && !initialJobs.length && !dirty.current && (
        <div className="mt-3 rounded-lg border border-slate-200 bg-white p-3 text-sm">
          <p>Start from {props.copyFrom.label} and change only what is different.</p>
          <button
            type="button"
            className="btn-secondary mt-2 w-full"
            onClick={() => update(() => props.copyFrom!.jobs)}
          >
            Copy {props.copyFrom.label} ({countText(props.copyFrom.jobs.length, "job")},{" "}
            {countText(props.copyFrom.jobs.reduce((n, j) => n + j.trucks.length, 0), "truck")})
          </button>
        </div>
      )}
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
                  // a job's new status is every truck's again
                  onChange={(id) => patchJob(job.key, { status_id: id, trucks: job.trucks.map((l) => ({ ...l, status_id: null })) })}
                />
                <JobCargo job={job} master={master} error={errors[`${job.key}:client`]?.message} onChange={(patch) => { patchJob(job.key, patch); clearError(`${job.key}:client`); }} />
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
                  options={toOptions(job.client_id)}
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
                        <span className="font-semibold text-slate-600">
                          Truck {li + 1}
                          <NoGps show={!!line.truck_id && !master.trucks.find((t) => t.id === line.truck_id)?.gps} />
                          {line.truck_id && <GpsLine info={props.gps?.[line.truck_id]} isToday={date === props.today} />}
                        </span>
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
                        <div>
                          <label className="label" htmlFor={`${line.key}-status`}>
                            Truck status
                          </label>
                          <select
                            id={`${line.key}-status`}
                            className="input"
                            value={line.status_id ?? ""}
                            onChange={(e) => {
                              patchLine(job.key, line.key, { status_id: e.target.value || null });
                              clearError(`${line.key}:status`);
                            }}
                          >
                            <option value="">Same as job{jobStatus(job) ? ` (${jobStatus(job)})` : ""}</option>
                            {truckStatuses.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.label}
                              </option>
                            ))}
                          </select>
                          {errors[`${line.key}:status`] && <p className="mt-1 text-sm text-red-700">{errors[`${line.key}:status`].message}</p>}
                        </div>
                        <div className="sm:col-span-2">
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
                      {line.crew && (line.crew.driver || line.crew.trailer) && (
                        <p className="mt-2 rounded bg-amber-50 px-2 py-1 text-sm text-amber-900">
                          {line.crew.driver && line.crew.trailer ? "Driver and trailer" : line.crew.driver ? "Driver" : "Trailer"} from the latest Ethos trip
                          {line.crew.trip ? ` (${line.crew.trip}${line.crew.day ? `, ${line.crew.day.slice(8, 10)}/${line.crew.day.slice(5, 7)}` : ""})` : ""}: please check.
                        </p>
                      )}
                      {line.truck_id && (line.driver_id || line.trailer_id) && (() => {
                        const t = master.trucks.find((x) => x.id === line.truck_id);
                        const canSet = (line.driver_id && !t?.usual_driver_id) || (line.trailer_id && !t?.usual_trailer_id);
                        return canSet ? (
                          <label className="mt-2 flex items-center gap-2 text-sm">
                            <input type="checkbox" checked={!!line.save_usual} onChange={(e) => patchLine(job.key, line.key, { save_usual: e.target.checked })} />
                            Save as {t?.label}&apos;s usual {[line.driver_id && !t?.usual_driver_id ? "driver" : null, line.trailer_id && !t?.usual_trailer_id ? "trailer" : null].filter(Boolean).join(" and ")}
                          </label>
                        ) : null;
                      })()}
                      {line.driver_id && (() => {
                        const here = usedHere.driver.get(line.driver_id);
                        const where = here && here.lineKey !== line.key ? `${here.label} (this list)` : busyBy.driver.get(line.driver_id);
                        return where ? (
                          <p className="mt-2 text-sm text-red-700">
                            {label(master.drivers, line.driver_id)} is on another truck today: {where}.
                          </p>
                        ) : null;
                      })()}
                      {line.truck_id && (!line.driver_id || !line.trailer_id) && (
                        <p className="mt-2 text-sm text-amber-800">
                          {!line.driver_id && !line.trailer_id ? "No driver or trailer yet." : !line.driver_id ? "No driver yet." : "No trailer yet."}{" "}
                          You can still save and add them later.
                        </p>
                      )}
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

      <div className="fixed inset-x-0 bottom-0 z-10 border-t border-slate-200 bg-white/95 px-4 py-3 backdrop-blur">
        <div className="mx-auto flex max-w-3xl items-center gap-3">
          <span className="text-sm text-slate-600">
            {countText(activeJobs.length, "job")} · {countText(truckCount, "truck")}
          </span>
          {props.onCancel && (
            <button type="button" className="btn-secondary ml-auto" onClick={cancelChanges}>
              Cancel
            </button>
          )}
          <button type="button" className={`btn-primary min-w-40 ${props.onCancel ? "" : "ml-auto"}`} disabled={saving} onClick={() => save()}>
            {saving ? "Saving…" : props.onCancel ? "Save changes" : "Save allocation"}
          </button>
        </div>
      </div>

      {stillOut && (
        <StillOutDialog
          asks={stillOut.asks}
          saving={saving}
          onCancel={() => setStillOut(null)}
          onAnswer={(answers) => {
            const pending = stillOut;
            setStillOut(null);
            send(pending.moves, pending.reasons, answers);
          }}
        />
      )}

      {asking && (
        <div className="fixed inset-0 z-30 flex items-end justify-center bg-black/40 p-4 sm:items-center" role="dialog" aria-modal="true" aria-label="Why the change?">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl bg-white p-4 shadow-xl">
            <h2 className="font-semibold">Why the change?</h2>
            <p className="mt-1 text-sm text-slate-600">The allocation was already saved. Say why for each change. It is kept in the change log.</p>
            <ol className="mt-3 space-y-4">
              {asking.changes.map((c) => (
                <li key={c.key} className="rounded-lg border border-slate-200 p-3">
                  <ReasonPicker
                    label={c.text}
                    options={CHANGE_REASONS}
                    value={reasons[c.key]?.reason ?? c.suggested ?? ""}
                    note={reasons[c.key]?.note ?? ""}
                    error={reasonErrors[c.key]}
                    onChange={(v) => {
                      setReasons((r) => ({ ...r, [c.key]: v as Reasons[string] }));
                      setReasonErrors((e) => ({ ...e, [c.key]: "" }));
                    }}
                  />
                </li>
              ))}
            </ol>
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                className="btn-primary flex-1"
                disabled={saving}
                onClick={() => {
                  // suggested reasons count as chosen
                  const given: Reasons = { ...reasons };
                  for (const c of asking.changes) if (!given[c.key]?.reason && c.suggested) given[c.key] = { reason: c.suggested, note: given[c.key]?.note ?? "" };
                  setReasons(given);
                  const problems = reasonProblems(asking.changes, given);
                  if (Object.keys(problems).length) return setReasonErrors(problems);
                  setAsking(null);
                  send(asking.moves, Object.fromEntries(asking.changes.map((c) => [c.key, given[c.key]])));
                }}
              >
                Save with these reasons
              </button>
              <button type="button" className="btn-secondary" onClick={() => setAsking(null)}>
                Back
              </button>
            </div>
          </div>
        </div>
      )}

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
    </div>
  );
}
