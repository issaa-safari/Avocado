"use client";
import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Combobox, type ComboOption } from "@/components/combobox";
import { ReasonPicker } from "@/components/reason-picker";
import { ReportPanel } from "@/components/report-panel";
import { NoGps } from "@/components/no-gps";
import { GpsLine } from "@/components/gps";
import { buildPayload, type JobDraft, type LineDraft, type SaveError } from "@/lib/allocation";
import {
  CHANGE_REASONS,
  changesNeedingReason,
  countText,
  reasonText,
  updateText,
} from "@/lib/allocation-changes";
import { formatDateTime } from "@/lib/dates";
import { saveAllocations, setJobStatus, setTruckStatus } from "./actions";
import { FLASH_KEY } from "./allocation-form";
import { JobFilePicker } from "./job-file-picker";
import { StillOutDialog } from "./still-out";
import { TruckProgressCard } from "./truck-progress";
import type { StillOutAnswer, StillOutAsk } from "@/lib/progress";
import type { ScreenProps } from "./allocation-screen";

type Props = ScreenProps & { baseName: string; dayLabel: string; onAmend: () => void };

/** What the quick-change dialog is doing. */
type Quick =
  | { mode: "change"; jobId: string; line: LineDraft }
  | { mode: "remove"; jobId: string; line: LineDraft }
  | { mode: "move"; jobId: string; line: LineDraft }
  | { mode: "cancel"; jobId: string };

const time = (ts: string) => formatDateTime(ts).slice(11);

export function SavedView(props: Props) {
  const { master, initialJobs: jobs, changes, cancelledId } = props;
  const router = useRouter();
  const [flash, setFlash] = useState<string | null>(null);
  const [quick, setQuick] = useState<Quick | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [busyStatus, startStatus] = useTransition();
  const [copied, setCopied] = useState(false);
  const [draftAt, setDraftAt] = useState<number | null>(null);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    try {
      const f = sessionStorage.getItem(FLASH_KEY);
      if (f) {
        sessionStorage.removeItem(FLASH_KEY);
        setFlash(f);
      }
      // unsaved changes kept on the phone (e.g. the network dropped while editing)
      const raw = localStorage.getItem(`alloc-draft:${props.base}:${props.date}`);
      if (raw) setDraftAt((JSON.parse(raw) as { at: number }).at);
    } catch {
      /* storage unavailable */
    }
  }, [props.base, props.date]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const name = (list: { id: string; label: string }[], id: string | null) => (id ? list.find((o) => o.id === id)?.label : undefined);
  const title = (j: JobDraft) => name(master.clients, j.client_id) ?? (j.details?.client_unknown ? "Client not known" : undefined) ?? name(master.jobTypes, j.job_type_id) ?? "Job";
  const trucks = jobs.reduce((n, j) => n + j.trucks.length, 0);

  // changes made after the PDF was last shared
  const unshared = useMemo(
    () => (props.lastSharedAt ? changes.filter((c) => c.created_at > props.lastSharedAt!) : []),
    [changes, props.lastSharedAt],
  );
  const update = unshared.length
    ? updateText({ base: props.baseName, dayLabel: props.dayLabel, jobs: jobs.map((j) => ({ id: j.id!, title: title(j) })), changes: unshared })
    : "";

  // a job's status: the steps and Completed (problems are per truck)
  const statusOrder = master.statuses.filter((s) => s.id !== cancelledId && (!master.jobStatusIds || master.jobStatusIds.includes(s.id)));
  const nextStatus = (id: string | null) => {
    const i = statusOrder.findIndex((s) => s.id === id);
    return i >= 0 && i < statusOrder.length - 1 ? statusOrder[i + 1] : undefined;
  };
  const moveStatus = (jobId: string, statusId: string) =>
    startStatus(async () => {
      setStatusError(null);
      const r = await setJobStatus(jobId, statusId);
      if (!r.ok) setStatusError(r.error ?? "Could not change the status.");
      else router.refresh();
    });

  const progressOf = (l: LineDraft) => (l.id ? props.progress?.[l.id] : undefined);

  const moveTruck = (lineId: string, statusId: string | null) =>
    startStatus(async () => {
      setStatusError(null);
      const r = await setTruckStatus(lineId, statusId);
      if (!r.ok) setStatusError(r.error ?? "Could not change the status.");
      else router.refresh();
    });

  return (
    <div>
      <div className="mt-3 rounded-lg bg-green-50 px-3 py-2 text-sm text-green-900" role="status">
        {flash ?? "Saved ✓"}
        {props.saved && (
          <span className="block text-xs text-green-800">
            Last saved {formatDateTime(props.saved.at)}
            {props.saved.by ? ` by ${props.saved.by}` : ""} · {countText(jobs.length, "job")} · {countText(trucks, "truck")}
          </span>
        )}
      </div>

      {draftAt && props.canEdit && (
        <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          You have unsaved changes from {formatDateTime(new Date(draftAt))}.
          <button type="button" className="btn-secondary mt-2 block min-h-10 py-2" onClick={props.onAmend}>
            Continue editing
          </button>
        </div>
      )}

      {unshared.length > 0 && (
        <section aria-label="Changed after sharing" className="mt-3 rounded-lg border-2 border-accent-500 bg-amber-50 p-3 text-sm">
          <p className="font-semibold text-amber-900">
            Changed after the PDF was shared ({countText(unshared.length, "change")}). Tell the group.
          </p>
          <pre className="mt-2 max-h-40 overflow-auto rounded bg-white p-2 text-xs whitespace-pre-wrap">{update}</pre>
          <div className="mt-2 flex flex-wrap gap-2">
            <a className="btn-primary min-h-10 py-2" href={`https://wa.me/?text=${encodeURIComponent(update)}`} target="_blank" rel="noopener noreferrer">
              Send update on WhatsApp
            </a>
            <button
              type="button"
              className="btn-secondary min-h-10 py-2"
              onClick={async () => {
                await navigator.clipboard?.writeText(update).catch(() => {});
                setCopied(true);
              }}
            >
              {copied ? "Copied ✓" : "Copy update"}
            </button>
          </div>
          <p className="mt-2 text-xs text-amber-900">Or make a new PDF below to share the whole allocation again.</p>
        </section>
      )}

      {statusError && (
        <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
          {statusError}
        </p>
      )}

      <div className="mt-4 space-y-4">
        {jobs.map((j, ji) => {
          const status = name(master.statuses, j.status_id);
          const next = nextStatus(j.status_id);
          const from = name(master.places, j.from_place_id);
          const to = name(master.places, j.to_place_id);
          const log = changes.filter((c) => c.job_id === j.id);
          return (
            <section key={j.key} className="card" aria-label={`Job ${ji + 1}`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="font-semibold">
                    {ji + 1}. {title(j)}
                    {j.vessel ? ` · ${j.vessel}` : ""}
                  </h2>
                  <p className="text-sm text-slate-600">
                    {[name(master.jobTypes, j.job_type_id), name(master.cargoTypes, j.cargo_type_id), from || to ? `${from ?? "?"} → ${to ?? "?"}` : null]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  {j.note && <p className="text-sm text-slate-600">Note: {j.note}</p>}
                  {!!j.details?.site_ids.length && (
                    <p className="text-sm text-slate-600">
                      Site{j.details.site_ids.length === 1 ? "" : "s"}: {j.details.site_ids.map((s) => master.sites?.find((x) => x.id === s)?.label ?? `Site ${s}`).join(", ")}
                    </p>
                  )}
                  {j.details?.client_unknown && !j.client_id && (
                    <p className="text-sm font-medium text-amber-800">Client not known · instruction from {j.details.instruction_by}</p>
                  )}
                </div>
                <span className="rounded-full bg-brand-50 px-2.5 py-1 text-xs font-semibold text-brand-900">{status ?? "No status"}</span>
              </div>

              {props.canEdit && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {next && (
                  <button type="button" className="btn-primary min-h-10 py-2 text-sm" disabled={busyStatus} onClick={() => moveStatus(j.id!, next.id)}>
                    → {next.label}
                  </button>
                )}
                <label className="sr-only" htmlFor={`${j.key}-status`}>
                  Status of job {ji + 1}
                </label>
                <select
                  id={`${j.key}-status`}
                  className="input w-auto py-2 text-sm"
                  value={j.status_id ?? ""}
                  disabled={busyStatus}
                  onChange={(e) => e.target.value && moveStatus(j.id!, e.target.value)}
                >
                  {statusOrder.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>
              )}

              <ul className="mt-3 divide-y divide-slate-100 rounded-lg border border-slate-200">
                {j.trucks.map((l) => (
                  <li key={l.key} className="flex flex-wrap items-center justify-between gap-2 p-3" aria-label={name(master.trucks, l.truck_id)}>
                    <div>
                      <span className="font-semibold">{name(master.trucks, l.truck_id)}</span>
                      <NoGps show={!master.trucks.find((t) => t.id === l.truck_id)?.gps} />
                      {" / "}
                      {name(master.trailers, l.trailer_id) ?? <span className="text-amber-800">no trailer</span>}
                      {" – "}
                      {name(master.drivers, l.driver_id) ?? <span className="text-amber-800">no driver</span>}
                      {!progressOf(l) && l.status_id && l.status_id !== j.status_id && (
                        <span className="ml-2 rounded-full bg-green-100 px-2 py-0.5 text-xs font-semibold text-green-900">
                          {name(master.statuses, l.status_id)}
                        </span>
                      )}
                      {l.remarks && <span className="block text-xs text-slate-500">{l.remarks}</span>}
                      {l.id && (
                        <JobFilePicker
                          lineId={l.id}
                          value={props.jobFiles?.[l.id] ?? null}
                          state={props.jobFileStates?.[l.id] ?? null}
                          clientId={j.client_id}
                          clientName={name(master.clients, j.client_id)}
                          plate={name(master.trucks, l.truck_id) ?? "truck"}
                          canEdit={!!props.canJobFile}
                          othersOnJob={j.trucks.filter((x) => x.id && x.id !== l.id).length}
                          othersHaveFile={j.trucks.some((x) => x.id && x.id !== l.id && props.jobFiles?.[x.id])}
                        />
                      )}
                      <GpsLine info={l.truck_id ? props.gps?.[l.truck_id] : undefined} isToday={props.date === props.today} />
                      {progressOf(l) && <TruckProgressCard p={progressOf(l)!} problems={master.problems ?? []} canEdit={props.canEdit} />}
                      {props.canEdit && !progressOf(l) && (
                        <>
                          <label className="sr-only" htmlFor={`${l.key}-tstatus`}>
                            Status of {name(master.trucks, l.truck_id)}
                          </label>
                          <select
                            id={`${l.key}-tstatus`}
                            className="input mt-1 w-auto py-1 text-xs"
                            value={l.status_id ?? ""}
                            disabled={busyStatus}
                            onChange={(e) => moveTruck(l.id!, e.target.value || null)}
                          >
                            <option value="">Same as job{status ? ` (${status})` : ""}</option>
                            {statusOrder.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.label}
                              </option>
                            ))}
                          </select>
                        </>
                      )}
                    </div>
                    {props.canEdit && (
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className="btn-secondary min-h-10 py-1.5 text-sm" onClick={() => setQuick({ mode: "change", jobId: j.id!, line: l })}>
                        Change
                      </button>
                      {jobs.length > 1 && (
                        <button type="button" className="btn-secondary min-h-10 py-1.5 text-sm" onClick={() => setQuick({ mode: "move", jobId: j.id!, line: l })}>
                          Move to another job
                        </button>
                      )}
                      <button type="button" className="btn-secondary min-h-10 py-1.5 text-sm text-red-700" onClick={() => setQuick({ mode: "remove", jobId: j.id!, line: l })}>
                        Take off
                      </button>
                    </div>
                    )}
                  </li>
                ))}
                {!j.trucks.length && <li className="p-3 text-sm text-slate-500">No trucks on this job.</li>}
              </ul>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                {log.length > 0 ? (
                  <details className="text-sm">
                    <summary className="cursor-pointer text-brand-700">Changes ({log.length})</summary>
                    <ol className="mt-2 space-y-1">
                      {log.map((c) => (
                        <li key={c.id}>
                          <span className="tabular-nums text-slate-500">{time(c.created_at)}</span> {c.detail}
                          {reasonText(c) ? ` · ${reasonText(c)}` : ""}
                          {c.by_name ? <span className="text-slate-500"> · {c.by_name}</span> : null}
                        </li>
                      ))}
                    </ol>
                  </details>
                ) : (
                  <span className="text-sm text-slate-400">No changes since it was saved.</span>
                )}
                {props.canEdit && (
                  <button type="button" className="text-sm font-medium text-red-700" onClick={() => setQuick({ mode: "cancel", jobId: j.id! })}>
                    Cancel job
                  </button>
                )}
              </div>
            </section>
          );
        })}
      </div>

      {props.canEdit && (
        <button type="button" className="btn-secondary mt-4 w-full" onClick={props.onAmend}>
          Edit the allocation (add jobs or trucks, change details)
        </button>
      )}

      {props.canReport && <ReportPanel
        kind="allocation"
        date={props.date}
        base={props.base}
        shift={props.slot === "day" ? undefined : props.slot}
        dirty={false} highlight={flash?.startsWith("Saved") ? 1 : 0} />}

      {quick && <QuickChange {...props} quick={quick} onClose={() => setQuick(null)} />}
    </div>
  );
}

/** One change from the saved view: replace a truck / driver / trailer, take a truck off, cancel a job. */
function QuickChange(props: Props & { quick: Quick; onClose: () => void }) {
  const { quick, master, initialJobs: saved, busy, cancelledId } = props;
  const router = useRouter();
  const line = quick.mode === "cancel" ? null : quick.line;
  const [truck, setTruck] = useState(line?.truck_id ?? null);
  const [driver, setDriver] = useState(line?.driver_id ?? null);
  const [trailer, setTrailer] = useState(line?.trailer_id ?? null);
  const [why, setWhy] = useState({ reason: "", note: "" });
  const [errors, setErrors] = useState<string[]>([]);
  const [move, setMove] = useState<SaveError | null>(null);
  const [target, setTarget] = useState<string>("");
  const [stillOut, setStillOut] = useState<{ asks: StillOutAsk[]; moves: string[] } | null>(null);
  const [saving, start] = useTransition();

  // the allocation as it would be after this change
  const edited = useMemo<JobDraft[]>(
    () =>
      saved.map((j) => {
        if (j.id !== quick.jobId) return j;
        if (quick.mode === "cancel") return { ...j, removed: true };
        if (quick.mode === "remove") return { ...j, trucks: j.trucks.filter((l) => l.id !== quick.line.id) };
        if (quick.mode === "move") return { ...j, trucks: j.trucks.filter((l) => l.id !== quick.line.id) };
        return { ...j, trucks: j.trucks.map((l) => (l.id === quick.line.id ? { ...l, truck_id: truck, driver_id: driver, trailer_id: trailer } : l)) };
      }),
    [saved, quick, truck, driver, trailer],
  ).map((j) =>
    // the truck moved to another job of this allocation: a new line there, same driver and trailer
    quick.mode === "move" && j.id === target
      ? { ...j, trucks: [...j.trucks, { key: `move-${quick.line.key}`, truck_id: quick.line.truck_id, trailer_id: quick.line.trailer_id, driver_id: quick.line.driver_id, remarks: quick.line.remarks, status_id: null }] }
      : j,
  );
  const needs = changesNeedingReason(saved, edited, master, cancelledId);
  const changed = JSON.stringify(edited) !== JSON.stringify(saved);

  // who has a truck / driver / trailer today already
  const hint = (kind: "truck_id" | "driver_id" | "trailer_id", id: string) => {
    for (const j of saved)
      for (const l of j.trucks)
        if (l[kind] === id && l.id !== line?.id) return `On ${name(master.clients, j.client_id) ?? "another job"} (this list)`;
    const b = busy.find((x) => x[kind] === id);
    return b ? `On ${b.label}` : undefined;
  };
  const opts = (list: { id: string; label: string }[], kind: "truck_id" | "driver_id" | "trailer_id"): ComboOption[] =>
    list.map((o) => {
      const h = hint(kind, o.id);
      return { id: o.id, label: o.label, hint: h, warn: !!h };
    });

  function submit(moves: string[] = [], answers?: Record<string, StillOutAnswer>) {
    setErrors([]);
    if (quick.mode === "move" && !target) return setErrors(["Choose the job it goes to."]);
    if (needs.length && !why.reason) return setErrors(["Choose a reason."]);
    if (why.reason === "other" && !why.note.trim()) return setErrors(["Type the reason."]);
    if (quick.mode === "change" && !truck) return setErrors(["Choose a truck."]);
    const reasons = Object.fromEntries(needs.map((n) => [n.key, why]));
    start(async () => {
      let res;
      try {
        res = await saveAllocations(buildPayload(props.date, props.base, edited, moves, reasons, props.slot, answers));
      } catch {
        return setErrors(["No network. Nothing was changed — try again when you have signal."]);
      }
      if (res.ok) {
        try {
          sessionStorage.setItem(FLASH_KEY, `Saved ✓ ${needs[0]?.text ?? "Change saved"}`);
        } catch {
          /* ignore */
        }
        props.onClose();
        router.refresh();
        return;
      }
      if (res.still_out?.length) return setStillOut({ asks: res.still_out, moves });
      const m = res.errors.find((e) => e.can_move);
      if (m) return setMove(m);
      setErrors(res.errors.map((e) => e.message));
    });
  }

  const heading =
    quick.mode === "cancel"
      ? `Cancel the ${name(master.clients, saved.find((j) => j.id === quick.jobId)?.client_id ?? null) ?? ""} job`
      : quick.mode === "remove"
        ? `Take ${name(master.trucks, line!.truck_id)} off the job`
        : quick.mode === "move"
          ? `Move ${name(master.trucks, line!.truck_id)} to another job`
          : `Change ${name(master.trucks, line!.truck_id)}`;

  return (
    <div className="fixed inset-0 z-30 flex items-end justify-center bg-black/40 p-4 sm:items-center" role="dialog" aria-modal="true" aria-label={heading}>
      <div className="max-h-[90vh] w-full max-w-lg space-y-4 overflow-y-auto rounded-xl bg-white p-4 shadow-xl">
        <h2 className="font-semibold">{heading}</h2>
        {quick.mode === "change" && (
          <div className="grid gap-3 sm:grid-cols-3">
            <Combobox label="Truck" compact options={opts(master.trucks, "truck_id")} value={truck} onChange={(id) => {
              setTruck(id);
              setMove(null);
              const t = master.trucks.find((x) => x.id === id);
              // a replacement truck usually comes with its own driver and trailer
              if (t && id !== line!.truck_id) {
                if (t.usual_driver_id) setDriver(t.usual_driver_id);
                if (t.usual_trailer_id) setTrailer(t.usual_trailer_id);
              }
            }} />
            <Combobox label="Trailer" compact options={opts(master.trailers, "trailer_id")} value={trailer} onChange={setTrailer} />
            <Combobox label="Driver" options={opts(master.drivers, "driver_id")} value={driver} onChange={setDriver} />
          </div>
        )}
        {quick.mode === "cancel" && <p className="text-sm text-slate-600">Its trucks become free. The job stays in history as Cancelled.</p>}
        {quick.mode === "move" && (
          <div>
            <label className="label" htmlFor="move-target">
              Goes to
            </label>
            <select id="move-target" className="input" value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">Choose the job…</option>
              {saved
                .filter((j) => j.id !== quick.jobId)
                .map((j, i) => (
                  <option key={j.id} value={j.id}>
                    {i + 1}. {name(master.clients, j.client_id) ?? name(master.jobTypes, j.job_type_id) ?? "Job"}
                    {j.to_place_id ? ` → ${name(master.places, j.to_place_id)}` : ""}
                  </option>
                ))}
            </select>
            <p className="mt-1 text-xs text-slate-500">Same driver and trailer. It starts at Allocated on the new job; its steps so far stay in the history.</p>
          </div>
        )}
        {needs.length > 0 && (
          <div>
            <p className="mb-2 text-sm text-slate-700">{needs.map((n) => n.text).join("; ")}</p>
            <ReasonPicker label="Why?" options={CHANGE_REASONS} value={why.reason} note={why.note} onChange={setWhy} />
          </div>
        )}
        {move && (
          <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            <p>{move.message}</p>
            <button type="button" className="btn-primary mt-2 min-h-10 py-2" disabled={saving} onClick={() => submit([move.truck_id!])}>
              Yes, move it here
            </button>
          </div>
        )}
        {errors.length > 0 && (
          <div role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
            {errors.map((e) => (
              <p key={e}>{e}</p>
            ))}
          </div>
        )}
        <div className="flex gap-2">
          <button type="button" className="btn-primary flex-1" disabled={saving || !changed} onClick={() => submit()}>
            {saving ? "Saving…" : quick.mode === "cancel" ? "Cancel the job" : quick.mode === "remove" ? "Take it off" : quick.mode === "move" ? "Move it" : "Save change"}
          </button>
          <button type="button" className="btn-secondary" onClick={props.onClose}>
            Back
          </button>
        </div>
      </div>
      {stillOut && (
        <StillOutDialog
          asks={stillOut.asks}
          saving={saving}
          onCancel={() => setStillOut(null)}
          onAnswer={(a) => {
            setStillOut(null);
            submit(stillOut.moves, a);
          }}
        />
      )}
    </div>
  );

  function name(list: { id: string; label: string }[], id: string | null) {
    return id ? list.find((o) => o.id === id)?.label : undefined;
  }
}
