"use client";
import { NoGps } from "@/components/no-gps";
import { ProgressSummary } from "@/components/progress-summary";
import type { TruckProgress } from "@/lib/progress";
import { arrivalSuggestion, shortTime, siteName, visitsText, type GpsVisit } from "@/lib/gps";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { Combobox, type ComboOption } from "@/components/combobox";
import { addDays, formatDate } from "@/lib/dates";
import {
  draftFromSaved,
  emptyTripLine,
  isNilLine,
  linePayload,
  bagsPerLoadWarning,
  loadsForBags,
  isOvernight,
  nightShiftStarted,
  parseNum,
  summaryText,
  totals,
  type RoadTrip,
  type SavedTripLine,
  type ReportShift,
  shiftName,
  type TripLineDraft,
  type TripSaveError,
  type UnitType,
} from "@/lib/shift";
import { ReportPanel } from "@/components/report-panel";
import { ReasonPicker } from "@/components/reason-picker";
import { NIL_REASONS, nilReasonLabel } from "@/lib/allocation-changes";
import { addMaster, addTruckToJob } from "../allocation/actions";
import { closeShift, markArrived, reopenShift, saveTripLines } from "./actions";

export type ShiftTruck = {
  truck_id: string;
  plate: string;
  allocation_truck_id: string | null;
  driver: string | null;
  trailer: string | null;
  client: string | null;
  vessel: string | null;
  route: string | null;
  cargo: string | null;
  unit_type: UnitType | null;
  /** linked to a GPS unit in Wialon */
  gps?: boolean;
};

export type ShiftStatus = {
  closed_at: string | null;
  closed_by_name: string | null;
  reopened_at: string | null;
  reopened_by_name: string | null;
  reopen_reason: string | null;
};

const TIME = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Nairobi", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const when = (iso: string) => `${formatDate(iso.slice(0, 10))} ${TIME.format(new Date(iso))}`;

type Props = {
  date: string;
  today: string;
  minDate?: string;
  maxDate: string;
  shift: ReportShift;
  /** the shifts this base reports: 1st / 2nd / 3rd (Mombasa), or the whole day */
  shifts: readonly ReportShift[];
  base: string;
  baseName: string;
  bases: { id: string; label: string }[];
  canPickBase: boolean;
  trucks: ShiftTruck[];
  saved: Record<string, SavedTripLine[]>;
  /** trips that left in an earlier shift and are still on the road */
  road: RoadTrip[];
  /** Stage 2B: delivery trucks' steps and time at the client, and trucks still out from earlier days */
  progress?: TruckProgress[];
  fleet: { id: string; label: string; base: string | null; gps?: boolean }[];
  /** the shift report's open / closed state (null = nothing saved yet) */
  status: ShiftStatus | null;
  /** permission "Enter trips" (else the report is read-only here) */
  canEnter: boolean;
  /** permission "Close the shift" */
  canClose: boolean;
  /** permission "Reopen a closed shift" */
  canReopen: boolean;
  /** the day's jobs, for "Add to allocation" (empty without the allocation permission) */
  jobs: { id: string; label: string }[];
  /** which allocation this shift works to ("1st shift allocation"); null = nothing allocated */
  allocationLabel?: string | null;
  /** GPS site visits during the shift, per truck id */
  gpsVisits?: Record<string, GpsVisit[]>;
};

type CardErrors = {
  general?: string;
  fields: Record<string, string>; // `${lineIndex}:${field}`
  confirm?: { containers: string[]; messages: string[] };
};

type Draft = { edits: Record<string, TripLineDraft[]>; extra: ShiftTruck[]; unit: Record<string, UnitType | null> };

const UNIT_CHOICES: { value: UnitType | ""; label: string }[] = [
  { value: "", label: "Trips only" },
  { value: "containers", label: "Containers" },
  { value: "coils", label: "Coils" },
  { value: "bags", label: "Fertilizer bags" },
];

export function ShiftForm(props: Props) {
  const { date, today, minDate, maxDate, shift, base, baseName, bases, canPickBase, fleet } = props;
  const router = useRouter();
  const draftKey = `shift-draft:${base}:${date}:${shift}`;

  const [saved, setSaved] = useState(props.saved);
  const [edits, setEdits] = useState<Record<string, TripLineDraft[]>>({});
  const [extra, setExtra] = useState<ShiftTruck[]>([]);
  const [unit, setUnit] = useState<Record<string, UnitType | null>>({}); // unit type chosen for "other" trucks
  const [open, setOpen] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, CardErrors>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{ text: string; warning: string | null; suggestions: { id: string; label: string }[] } | null>(null);
  const [fleetList, setFleetList] = useState(fleet);
  const [closing, setClosing] = useState(false);
  const [closeError, setCloseError] = useState<{ error: string; missing: string[] } | null>(null);
  const [reopen, setReopen] = useState<{ reason: string; error?: string; busy?: boolean } | null>(null);
  const [addJob, setAddJob] = useState<Record<string, string>>({});
  const [adding, setAdding] = useState<string | null>(null);
  const [arriving, setArriving] = useState<string | null>(null);
  const closed = !!props.status?.closed_at;
  // closed, or this person can't enter trips: nothing to edit
  const locked = closed || !props.canEnter;
  const loaded = useRef(false);

  // ---- draft on the phone ------------------------------------------------------
  useEffect(() => {
    try {
      const raw = localStorage.getItem(draftKey);
      const flashMsg = sessionStorage.getItem("shift-flash");
      /* eslint-disable react-hooks/set-state-in-effect -- reading browser storage once after mount */
      if (raw) {
        const d = JSON.parse(raw) as Draft;
        setEdits(d.edits ?? {});
        setExtra(d.extra ?? []);
        setUnit(d.unit ?? {});
        if (Object.keys(d.edits ?? {}).length) setNotice("Unsaved changes from this phone were restored. Tap Save on each truck.");
      }
      if (flashMsg) {
        setFlash(flashMsg);
        sessionStorage.removeItem("shift-flash");
      }
      /* eslint-enable react-hooks/set-state-in-effect */
    } catch {
      // storage unavailable: carry on without drafts
    }
    loaded.current = true;
  }, [draftKey]);

  useEffect(() => {
    if (!loaded.current) return;
    try {
      if (Object.keys(edits).length || extra.length) localStorage.setItem(draftKey, JSON.stringify({ edits, extra, unit } satisfies Draft));
      else localStorage.removeItem(draftKey);
    } catch {
      // ignore
    }
  }, [draftKey, edits, extra, unit]);

  const dirty = Object.keys(edits).length > 0;
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  // ---- the list ------------------------------------------------------------------
  const trucks = useMemo(() => {
    const seen = new Set(props.trucks.map((t) => t.truck_id));
    return [...props.trucks, ...extra.filter((t) => !seen.has(t.truck_id))];
  }, [props.trucks, extra]);

  const unitOf = (t: ShiftTruck): UnitType | null =>
    t.truck_id in unit ? unit[t.truck_id] : (t.unit_type ?? saved[t.truck_id]?.[0]?.unit_type ?? null);

  const linesOf = (t: ShiftTruck): TripLineDraft[] =>
    edits[t.truck_id] ?? (saved[t.truck_id]?.length
      ? saved[t.truck_id].map(draftFromSaved)
      : [{ ...emptyTripLine(unitOf(t)), key: `${t.truck_id}:first` }]); // stable key: typing finds the line

  // still on the road from an earlier shift: counts as reported
  const roadOf = (truckId: string) => props.road.filter((r) => r.truck_id === truckId);
  const openRoad = (truckId: string) => roadOf(truckId).filter((r) => !r.arrived_in);
  const allocatedCount = props.trucks.filter((t) => t.allocation_truck_id).length;
  const reportedAllocated = props.trucks.filter(
    (t) => t.allocation_truck_id && (saved[t.truck_id]?.length || roadOf(t.truck_id).length),
  ).length;
  const totalTrips = Object.values(saved)
    .flat()
    .reduce((s, l) => s + l.trips, 0);

  // ---- navigation --------------------------------------------------------------
  function go(next: { date?: string; shift?: ReportShift; base?: string }) {
    const p = new URLSearchParams({ date: next.date ?? date, shift: next.shift ?? shift });
    if (canPickBase) p.set("base", next.base ?? base);
    router.push(`/shift?${p}`);
  }

  function pickShift(s: ReportShift) {
    // Rule 7: before noon, "Night" / "3rd" means last night's shift.
    if (isOvernight(s) && !nightShiftStarted(date)) {
      setNotice(`${s} shift reports posted in the morning belong to ${formatDate(addDays(date, -1))}, the day the shift started.`);
      go({ shift: s, date: addDays(date, -1) });
    } else go({ shift: s });
  }

  // ---- editing -------------------------------------------------------------------
  function setLines(t: ShiftTruck, lines: TripLineDraft[]) {
    setEdits((e) => ({ ...e, [t.truck_id]: lines }));
    setFlash(null);
  }

  function updateLine(t: ShiftTruck, key: string, patch: Partial<TripLineDraft>) {
    setLines(
      t,
      linesOf(t).map((l) => (l.key === key ? { ...l, ...patch } : l)),
    );
    setErrors((e) => {
      if (!e[t.truck_id]) return e;
      const { [t.truck_id]: _drop, ...rest } = e; // eslint-disable-line @typescript-eslint/no-unused-vars
      return rest;
    });
  }

  function changeUnit(t: ShiftTruck, u: UnitType | null) {
    setUnit((m) => ({ ...m, [t.truck_id]: u }));
    setLines(
      t,
      linesOf(t).map((l) => ({ ...l, unit_type: u })),
    );
  }

  function discard(t: ShiftTruck) {
    setEdits(({ [t.truck_id]: _drop, ...rest }) => rest); // eslint-disable-line @typescript-eslint/no-unused-vars
    setErrors(({ [t.truck_id]: _drop, ...rest }) => rest); // eslint-disable-line @typescript-eslint/no-unused-vars
    if (!saved[t.truck_id]?.length) setExtra((x) => x.filter((e) => e.truck_id !== t.truck_id));
    setOpen(null);
  }

  // ---- saving --------------------------------------------------------------------
  async function save(t: ShiftTruck, lines: TripLineDraft[], confirm: string[] = []) {
    setSaving(t.truck_id);
    setFlash(null);
    try {
      const res = await saveTripLines({
        date,
        base_id: base,
        shift,
        truck_id: t.truck_id,
        confirm_containers: confirm,
        lines: lines.map(linePayload),
      });
      if (res.ok) {
        setSaved((s) => ({ ...s, [t.truck_id]: res.lines }));
        setEdits(({ [t.truck_id]: _drop, ...rest }) => rest); // eslint-disable-line @typescript-eslint/no-unused-vars
        setErrors(({ [t.truck_id]: _drop, ...rest }) => rest); // eslint-disable-line @typescript-eslint/no-unused-vars
        setOpen(null);
        const road = res.lines.filter((l) => l.on_road).length;
        const what = !res.lines.length
          ? "removed"
          : road === res.lines.length
            ? "🚚 on the road (counts when it arrives)"
            : `${summaryText(res.trips, res.units, res.lines[0]?.unit_type ?? null)}${road ? " · 🚚 on the road" : ""}`;
        setFlash(`${t.plate} saved ✓ ${what}${res.lines.length && !res.on_allocation ? " · not on allocation" : ""}`);
        router.refresh();
        return;
      }
      const ce: CardErrors = { fields: {} };
      const repeats = res.errors.filter((e) => e.code === "container_repeat" && e.can_confirm);
      if (repeats.length && repeats.length === res.errors.length) {
        ce.confirm = { containers: [...confirm, ...repeats.map((e) => e.container!)], messages: repeats.map((e) => e.message) };
      }
      for (const e of res.errors as TripSaveError[]) {
        if (ce.confirm) break; // shown once, in the confirm box
        if (e.line != null && e.field) ce.fields[`${e.line}:${e.field}`] = e.message;
        else ce.general = e.message;
      }
      setErrors((x) => ({ ...x, [t.truck_id]: ce }));
      setEdits((x) => ({ ...x, [t.truck_id]: lines })); // keep what was typed
      setOpen(t.truck_id);
    } catch {
      setErrors((x) => ({
        ...x,
        [t.truck_id]: { fields: {}, general: "No connection. Your entry is kept on this phone; tap Save again when you have signal." },
      }));
      setEdits((x) => ({ ...x, [t.truck_id]: lines }));
    } finally {
      setSaving(null);
    }
  }

  // ---- on the road -----------------------------------------------------------------
  async function arrived(lineId: string, plate: string) {
    setArriving(lineId);
    setFlash(null);
    const r = await markArrived(lineId, date, base, shift);
    setArriving(null);
    if (!r.ok) {
      setNotice(r.error);
      return;
    }
    try {
      sessionStorage.setItem("shift-flash", `${plate} arrived ✓ The trip now counts in the ${shiftName(shift).toLowerCase()} report.`);
    } catch {
      // ignore
    }
    window.location.reload(); // unsaved typing is kept on the phone
  }

  // ---- other trucks ----------------------------------------------------------------
  const inList = new Set(trucks.map((t) => t.truck_id));
  const fleetOptions: ComboOption[] = fleetList
    .filter((t) => !inList.has(t.id))
    .map((t) => ({ id: t.id, label: t.label, hint: t.base && t.base !== baseName ? `${t.base} truck · not on allocation` : "Not on allocation", warn: true }));

  function addOther(id: string, label?: string) {
    const t = fleetList.find((x) => x.id === id) ?? (label ? { id, label, base: baseName } : undefined);
    if (!t) return;
    const card: ShiftTruck = {
      truck_id: t.id,
      plate: t.label,
      allocation_truck_id: null,
      driver: null,
      trailer: null,
      client: null,
      vessel: null,
      route: null,
      cargo: null,
      unit_type: null,
      gps: "gps" in t ? t.gps : false,
    };
    setExtra((x) => [...x, card]);
    setEdits((e) => ({ ...e, [t.id]: [emptyTripLine(null)] }));
    setOpen(t.id);
  }

  async function requestAddTruck(text: string, confirmed = false) {
    const res = await addMaster("truck", text, confirmed);
    if (res.ok) {
      setFleetList((f) => (f.some((x) => x.id === res.item.id) ? f : [...f, { id: res.item.id, label: res.item.label, base: baseName }]));
      setDialog(null);
      addOther(res.item.id, res.item.label);
      if (!res.existed) setNotice(`Added ${res.item.label}. The admin will review it.`);
    } else if ("confirm" in res) {
      setDialog({ text, warning: res.confirm.warning, suggestions: res.confirm.suggestions });
    } else {
      setNotice(res.error);
      setDialog(null);
    }
  }

  // ---- close / reopen / add to allocation -------------------------------------------
  async function close() {
    if (dirty) {
      setCloseError({ error: "Save or cancel the unsaved trucks first.", missing: [] });
      return;
    }
    setClosing(true);
    setCloseError(null);
    try {
      const r = await closeShift(date, base, shift);
      if (r.ok) {
        setFlash(`${shiftName(shift)} closed ✓ Now make the PDF report and share it.`);
        router.refresh();
      } else setCloseError({ error: r.error, missing: r.missing ?? [] });
    } catch {
      setCloseError({ error: "No connection. Try again when you have signal.", missing: [] });
    } finally {
      setClosing(false);
    }
  }

  async function doReopen() {
    if (!reopen) return;
    if (!reopen.reason.trim()) return setReopen({ ...reopen, error: "Say why it is being reopened." });
    setReopen({ ...reopen, busy: true, error: undefined });
    try {
      const r = await reopenShift(date, base, shift, reopen.reason.trim());
      if (r.ok) {
        setReopen(null);
        setFlash(`${shiftName(shift)} reopened. Close it again when the changes are saved.`);
        router.refresh();
      } else setReopen({ ...reopen, busy: false, error: r.error });
    } catch {
      setReopen({ ...reopen, busy: false, error: "No connection. Try again." });
    }
  }

  async function addToAllocation(t: ShiftTruck) {
    const job = addJob[t.truck_id] ?? props.jobs[0]?.id;
    if (!job) return;
    setAdding(t.truck_id);
    try {
      const r = await addTruckToJob(job, t.truck_id);
      if (r.ok) {
        setFlash(`${t.plate} added to the allocation ✓ ${props.jobs.find((j) => j.id === job)?.label.replace(/^\d+\. /, "") ?? ""}`);
        router.refresh();
      } else setErrors((x) => ({ ...x, [t.truck_id]: { fields: {}, general: r.error ?? "Could not add it." } }));
    } finally {
      setAdding(null);
    }
  }

  // ---- render ----------------------------------------------------------------------
  const nightNotStarted = isOvernight(shift) && !nightShiftStarted(date);

  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-4 pt-4 pb-10">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">Shift report</h1>
          <p className="text-sm text-slate-600">
            {formatDate(date)}
            {date === today ? " (today)" : date === addDays(today, -1) ? " (yesterday)" : ""} · {shiftName(shift)} · {baseName}
          </p>
        </div>
        <div className="flex gap-2">
          <div>
            <label htmlFor="shift-date" className="label">
              Date
            </label>
            <input
              id="shift-date"
              type="date"
              className="input"
              value={date}
              min={minDate}
              max={maxDate}
              onChange={(e) => e.target.value && go({ date: e.target.value })}
            />
          </div>
          {canPickBase && (
            <div>
              <label htmlFor="shift-base" className="label">
                Base
              </label>
              <select id="shift-base" className="input" value={base} onChange={(e) => go({ base: e.target.value })}>
                {bases.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </div>

      <div className="mt-3 flex gap-1 overflow-x-auto" role="group" aria-label="Shift">
        {props.shifts.map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={s === shift}
            className={`min-w-14 flex-1 rounded-lg border px-3 py-2 text-sm font-semibold ${
              s === shift ? "border-brand-700 bg-brand-700 text-white" : "border-slate-300 bg-white text-slate-700"
            }`}
            onClick={() => s !== shift && pickShift(s)}
          >
            {s === "Day" ? "Whole day" : s}
          </button>
        ))}
      </div>

      <ProgressSummary rows={props.progress ?? []} date={date} />

      {nightNotStarted && (
        <p role="alert" className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Tonight&apos;s {shift} shift hasn&apos;t started yet. Last night&apos;s report belongs to {formatDate(addDays(date, -1))}.{" "}
          <button type="button" className="font-semibold underline" onClick={() => go({ date: addDays(date, -1) })}>
            Go to {formatDate(addDays(date, -1))}
          </button>
        </p>
      )}

      <div className="mt-3">
        <p className="text-sm text-slate-700">
          <strong>
            {reportedAllocated} of {allocatedCount}
          </strong>{" "}
          allocated trucks reported · <strong>{totalTrips}</strong> trips this shift
        </p>
        {props.allocationLabel && <p className="text-xs text-slate-500">Trucks from the {props.allocationLabel}</p>}
        {allocatedCount > 0 && (
          <div
            className="mt-1 h-2 overflow-hidden rounded-full bg-slate-200"
            role="progressbar"
            aria-label="Allocated trucks reported"
            aria-valuemin={0}
            aria-valuemax={allocatedCount}
            aria-valuenow={reportedAllocated}
          >
            <div
              className={`h-full rounded-full ${reportedAllocated === allocatedCount ? "bg-green-600" : "bg-brand-600"}`}
              style={{ width: `${(100 * reportedAllocated) / allocatedCount}%` }}
            />
          </div>
        )}
      </div>

      {closed && (
        <div role="status" aria-label="Shift closed" className="mt-3 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-900">
          <p className="font-semibold">🔒 Closed {when(props.status!.closed_at!)}{props.status!.closed_by_name ? ` by ${props.status!.closed_by_name}` : ""}</p>
          <p>The report is locked.{props.canReopen ? "" : " Ask someone who can reopen shift reports if something must change."}</p>
          {props.canReopen && (
            <button type="button" className="mt-1 font-semibold underline" onClick={() => setReopen({ reason: "" })}>
              Reopen to make changes
            </button>
          )}
        </div>
      )}
      {!closed && props.status?.reopened_at && (
        <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Reopened {when(props.status.reopened_at)}
          {props.status.reopened_by_name ? ` by ${props.status.reopened_by_name}` : ""}: {props.status.reopen_reason}
        </p>
      )}

      {flash && (
        <p role="status" className="mt-3 rounded-lg bg-green-50 px-3 py-2 text-sm font-medium text-green-800">
          {flash}
        </p>
      )}
      {notice && (
        <p className="mt-3 rounded-lg bg-blue-50 px-3 py-2 text-sm text-blue-900">
          {notice}{" "}
          <button type="button" className="underline" onClick={() => setNotice(null)}>
            OK
          </button>
        </p>
      )}

      {allocatedCount === 0 && (
        <p className="mt-4 rounded-lg border border-dashed border-slate-300 p-4 text-sm text-slate-600">
          No trucks are allocated for {baseName} on {formatDate(date)}. Use “Add other truck” below, or ask the dispatcher to save the
          allocation first.
        </p>
      )}

      <ul className="mt-4 space-y-3">
        {trucks.map((t) => {
          const isOpen = open === t.truck_id;
          const lines = linesOf(t);
          const ut = unitOf(t);
          const savedLines = saved[t.truck_id] ?? [];
          const isDirty = !!edits[t.truck_id];
          const err = errors[t.truck_id];
          const sum = isDirty ? totals(lines) : null;
          const savedTrips = savedLines.reduce((s, l) => s + l.trips, 0);
          const roadEarlier = roadOf(t.truck_id);
          const roadHere = savedLines.filter((l) => l.on_road);
          const onRoad = roadEarlier.length + roadHere.length > 0;
          const workedLines = savedLines.filter((l) => !l.on_road);
          const savedUnits = savedLines.reduce((s, l) => s + (l.units ?? 0), 0);
          // 0 trips (not on the road) is never a green tick: amber, with the reason, or "no reason" on old lines saved before reasons were needed.
          const zeroTrips = savedLines.length > 0 && savedTrips === 0 && !onRoad;
          const nilWhy = zeroTrips ? nilReasonLabel(savedLines.find((l) => l.nil_reason)?.nil_reason) || "no reason given" : "";
          const missing = closeError?.missing.includes(t.plate);
          const status = isDirty
            ? { text: "Unsaved", cls: "bg-amber-100 text-amber-900" }
            : onRoad && !workedLines.length
              ? { text: "🚚 On the road", cls: "bg-sky-100 text-sky-900" }
              : zeroTrips
              ? {
                  text: `${summaryText(savedTrips, savedUnits, savedLines[0]?.unit_type ?? null)} · ${nilWhy}`,
                  cls: "bg-amber-100 text-amber-900",
                }
              : savedLines.length
              ? {
                  text: `✓ ${summaryText(savedTrips, savedUnits, savedLines[0]?.unit_type ?? null)}${nilWhy ? ` · ${nilWhy}` : ""}${onRoad ? " · 🚚 on the road" : ""}`,
                  cls: "bg-green-100 text-green-800",
                }
              : { text: "Not reported", cls: missing ? "bg-red-100 text-red-800" : "bg-slate-100 text-slate-600" };
          return (
            <li key={t.truck_id}>
              <section aria-label={t.plate} className={`card p-0 ${isOpen ? "border-brand-600" : missing ? "border-red-400" : ""}`}>
                <button
                  type="button"
                  aria-expanded={locked ? undefined : isOpen}
                  disabled={locked}
                  className="flex w-full items-start justify-between gap-3 p-4 text-left"
                  onClick={() => setOpen(isOpen ? null : t.truck_id)}
                >
                  <span className="min-w-0">
                    <span className="block text-lg font-bold tracking-wide">
                      {t.plate}
                      <NoGps show={!t.gps} />
                    </span>
                    {(props.gpsVisits?.[t.truck_id]?.length ?? 0) > 0 && (
                      <span className="block text-xs text-slate-500" data-testid="gps-visits">
                        📍 GPS: {visitsText(props.gpsVisits![t.truck_id])}
                      </span>
                    )}
                    {t.allocation_truck_id ? (
                      <span className="block text-sm text-slate-600">
                        {[t.driver, t.trailer].filter(Boolean).join(" · ") || "No driver entered"}
                        <br />
                        {[t.client, t.vessel].filter(Boolean).join(" · ")}
                        {t.route ? (
                          <>
                            <br />
                            {t.route}
                          </>
                        ) : null}
                      </span>
                    ) : (
                      <span className="mt-1 inline-block rounded bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">
                        Not on allocation
                      </span>
                    )}
                  </span>
                  <span className={`max-w-[55%] shrink-0 rounded-2xl px-2 py-1 text-right text-xs leading-tight font-semibold ${status.cls}`}>{status.text}</span>
                </button>

                {onRoad && (
                  <ul aria-label={`${t.plate} on the road`} className="space-y-2 border-t border-slate-100 px-4 py-3">
                    {[
                      ...roadEarlier.map((r) => ({
                        id: r.id,
                        since: `since ${formatDate(r.started_date)} ${shiftName(r.started_shift)}${r.arrived_in ? ` · arrived ${r.arrived_in}` : ""}`,
                        done: !!r.arrived_in,
                        trips: r.trips ?? 0,
                        units: r.units,
                        unitType: r.unit_type,
                        dn: r.dn_or_gate_pass,
                        client: r.client,
                      })),
                      ...roadHere.map((l) => ({
                        id: l.id,
                        since: "left this shift",
                        done: false,
                        trips: l.road_trips ?? 0,
                        units: l.road_units,
                        unitType: l.unit_type,
                        dn: l.dn_or_gate_pass,
                        client: null,
                      })),
                    ].map((r) => (
                      <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-sky-50 px-3 py-2 text-sm text-sky-950">
                        <span>
                          <span className="font-semibold">🚚 On the road</span> {r.since}
                          <span className="block text-xs text-sky-900">
                            {[summaryText(r.trips, r.units, r.unitType), r.dn ? `DN ${r.dn}` : null, r.client].filter(Boolean).join(" · ")}
                          </span>
                        </span>
                        {!r.done && (() => {
                          const g = arrivalSuggestion(props.gpsVisits?.[t.truck_id] ?? []);
                          return g ? (
                            <span className="basis-full text-xs text-sky-900" data-testid="gps-arrival">
                              📍 GPS: arrived {siteName(g.site)} at {shortTime(g.arrived_at)}
                              {g.ongoing ? " (still there)" : ""}
                            </span>
                          ) : null;
                        })()}
                        {!locked && !r.done && (
                          <button
                            type="button"
                            className="btn-primary min-h-10 py-2 text-sm"
                            disabled={arriving === r.id || isDirty}
                            onClick={() => arrived(r.id, t.plate)}
                          >
                            {arriving === r.id ? "Saving…" : "Arrived"}
                          </button>
                        )}
                      </li>
                    ))}
                    {!locked && isDirty && openRoad(t.truck_id).length + roadHere.length > 0 && <li className="text-xs text-slate-500">Save or cancel the changes below first.</li>}
                  </ul>
                )}

                {!t.allocation_truck_id && savedLines.length > 0 && props.jobs.length > 0 && (
                  <div className="flex flex-wrap items-end gap-2 border-t border-slate-100 px-4 py-3">
                    <div className="min-w-40 flex-1">
                      <label className="label" htmlFor={`job-${t.truck_id}`}>
                        Add {t.plate} to the allocation
                      </label>
                      <select
                        id={`job-${t.truck_id}`}
                        className="input py-2"
                        value={addJob[t.truck_id] ?? props.jobs[0].id}
                        onChange={(e) => setAddJob((m) => ({ ...m, [t.truck_id]: e.target.value }))}
                      >
                        {props.jobs.map((j) => (
                          <option key={j.id} value={j.id}>
                            {j.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <button type="button" className="btn-secondary" disabled={adding === t.truck_id} onClick={() => addToAllocation(t)}>
                      {adding === t.truck_id ? "Adding…" : "Add to allocation"}
                    </button>
                    {!isOpen && err?.general && <p className="w-full text-sm text-red-700">{err.general}</p>}
                  </div>
                )}

                {isOpen && !locked && (
                  <div className="space-y-3 border-t border-slate-100 p-4">
                    <div>
                      <label className="label" htmlFor={`unit-${t.truck_id}`}>
                        Counting
                      </label>
                      <select
                        id={`unit-${t.truck_id}`}
                        className="input"
                        value={ut ?? ""}
                        onChange={(e) => changeUnit(t, (e.target.value || null) as UnitType | null)}
                      >
                        {UNIT_CHOICES.map((c) => (
                          <option key={c.value} value={c.value}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                      {t.cargo && <p className="mt-1 text-xs text-slate-500">Cargo on the allocation: {t.cargo}</p>}
                    </div>

                    {lines.map((l, i) => (
                      <LineEditor
                        key={l.key}
                        index={i}
                        count={lines.length}
                        line={{ ...l, unit_type: ut }}
                        errors={err?.fields ?? {}}
                        onChange={(patch) => updateLine(t, l.key, patch)}
                        onRemove={() => setLines(t, lines.filter((x) => x.key !== l.key))}
                      />
                    ))}

                    <button
                      type="button"
                      className="btn-secondary w-full"
                      onClick={() => setLines(t, [...lines, emptyTripLine(ut, "1")])}
                    >
                      + Another {ut === "containers" ? "container / gate pass" : "gate pass / DN"}
                    </button>

                    {sum && (
                      <p className="text-sm text-slate-700">
                        Total: <strong>{summaryText(sum.trips, sum.units, ut)}</strong>
                      </p>
                    )}

                    {err?.confirm && (
                      <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                        {err.confirm.messages.map((m) => (
                          <p key={m}>{m}</p>
                        ))}
                        <div className="mt-2 flex gap-2">
                          <button
                            type="button"
                            className="btn-primary"
                            onClick={() =>
                              save(
                                t,
                                lines.map((x) => ({ ...x, unit_type: ut })),
                                err.confirm!.containers,
                              )
                            }
                          >
                            Yes, count it again
                          </button>
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={() => setErrors(({ [t.truck_id]: _drop, ...rest }) => rest)} // eslint-disable-line @typescript-eslint/no-unused-vars
                          >
                            No, let me fix it
                          </button>
                        </div>
                      </div>
                    )}
                    {err?.general && !err.confirm && (
                      <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
                        {err.general}
                      </p>
                    )}

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        className="btn-primary flex-1"
                        disabled={saving === t.truck_id}
                        onClick={() =>
                          save(
                            t,
                            lines.map((x) => ({ ...x, unit_type: ut })),
                          )
                        }
                      >
                        {saving === t.truck_id ? "Saving…" : `Save ${t.plate}`}
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={saving === t.truck_id}
                        onClick={() => setLines(t, [{ ...emptyTripLine(ut, "0"), units: ut === "containers" ? "0" : "", tripsTyped: true, id: savedLines[0]?.id }])}
                      >
                        NIL – didn&apos;t work
                      </button>
                    </div>
                    <div className="flex justify-between text-sm">
                      {isDirty || (!savedLines.length && !t.allocation_truck_id) ? (
                        <button type="button" className="text-slate-500 underline" onClick={() => discard(t)}>
                          Cancel changes
                        </button>
                      ) : (
                        <span />
                      )}
                      {savedLines.length > 0 && (
                        <button
                          type="button"
                          className="text-red-700 underline"
                          disabled={saving === t.truck_id}
                          onClick={() => {
                            if (confirm(`Remove ${t.plate} from the ${shiftName(shift).toLowerCase()} report?`)) save(t, []);
                          }}
                        >
                          Remove from this report
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </section>
            </li>
          );
        })}
      </ul>

      {!locked && (
      <section className="card mt-6">
        <h2 className="font-semibold">Add other truck</h2>
        <p className="mb-2 text-sm text-slate-600">A truck that worked this shift but isn&apos;t on the allocation. It will be flagged.</p>
        <Combobox
          label="Truck not on the allocation"
          options={fleetOptions}
          value={null}
          compact
          onChange={(id) => id && addOther(id)}
          onAdd={(text) => requestAddTruck(text)}
          placeholder="Type the plate…"
        />
      </section>
      )}

      {closed ? (
        <ReportPanel kind="shift" date={date} base={base} shift={shift} dirty={dirty} />
      ) : !props.canClose ? (
        <p className="card mt-6 text-sm text-slate-600">Someone with the &ldquo;Close the shift&rdquo; permission closes this report.</p>
      ) : (
        <section className="card mt-6" aria-label="Close the shift">
          <h2 className="font-semibold">Close the shift</h2>
          <p className="text-sm text-slate-600">
            When every allocated truck has its trips or a NIL reason, close the shift. The report is then locked and you can make the PDF to share.
          </p>
          {closeError && (
            <div role="alert" className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
              {closeError.missing.length ? (
                <>
                  <p className="font-semibold">Not reported yet:</p>
                  <ul className="mt-1 flex flex-wrap gap-2">
                    {closeError.missing.map((plate) => {
                      const tr = trucks.find((x) => x.plate === plate);
                      return (
                        <li key={plate}>
                          <button
                            type="button"
                            className="rounded-full border border-red-300 bg-white px-3 py-1 font-semibold"
                            onClick={() => tr && setOpen(tr.truck_id)}
                          >
                            {plate}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  <p className="mt-1">Enter their trips, or tap NIL and say why.</p>
                </>
              ) : (
                closeError.error
              )}
            </div>
          )}
          <button type="button" className="btn-primary mt-3 w-full" disabled={closing} onClick={close}>
            {closing ? "Closing…" : shift === "Day" ? "Close the whole-day report" : `Close the ${shift} shift`}
          </button>
        </section>
      )}

      {reopen && (
        <div className="fixed inset-0 z-30 flex items-end justify-center bg-black/40 p-4 sm:items-center" role="dialog" aria-modal="true" aria-label="Reopen the shift report">
          <div className="w-full max-w-md rounded-xl bg-white p-4 shadow-xl">
            <h2 className="font-semibold">Reopen the {shiftName(shift).toLowerCase()} report?</h2>
            <p className="mt-1 text-sm text-slate-600">It can then be changed. Close it again afterwards and share the new PDF.</p>
            <label className="label mt-3" htmlFor="reopen-reason">
              Why?
            </label>
            <input
              id="reopen-reason"
              className="input"
              value={reopen.reason}
              placeholder="e.g. KDX563S trips were missed"
              onChange={(e) => setReopen({ reason: e.target.value })}
            />
            {reopen.error && <p className="mt-1 text-sm text-red-700">{reopen.error}</p>}
            <div className="mt-3 flex gap-2">
              <button type="button" className="btn-primary flex-1" disabled={reopen.busy} onClick={doReopen}>
                {reopen.busy ? "Reopening…" : "Reopen"}
              </button>
              <button type="button" className="btn-secondary" onClick={() => setReopen(null)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {dialog && (
        <div className="fixed inset-0 z-30 flex items-end justify-center bg-black/40 p-4 sm:items-center" role="dialog" aria-modal="true">
          <div className="w-full max-w-md rounded-xl bg-white p-4 shadow-xl">
            <h2 className="font-semibold">{dialog.text.toUpperCase().replace(/[^A-Z0-9]/g, "")} isn&apos;t in the fleet</h2>
            {dialog.warning && <p className="mt-2 text-sm text-amber-800">{dialog.warning}</p>}
            {dialog.suggestions.length > 0 && <p className="mt-3 text-sm text-slate-600">Did you mean:</p>}
            <div className="mt-2 flex flex-col gap-2">
              {dialog.suggestions.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className="btn-primary"
                  onClick={() => {
                    setDialog(null);
                    addOther(s.id);
                  }}
                >
                  Use {s.label}
                </button>
              ))}
              <button type="button" className="btn-secondary" onClick={() => requestAddTruck(dialog.text, true)}>
                Add {dialog.text.toUpperCase().replace(/[^A-Z0-9]/g, "")} as a new truck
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

function LineEditor({
  index,
  count,
  line,
  errors,
  onChange,
  onRemove,
}: {
  index: number;
  count: number;
  line: TripLineDraft;
  errors: Record<string, string>;
  onChange: (patch: Partial<TripLineDraft>) => void;
  onRemove: () => void;
}) {
  const id = `${line.key}`;
  // containers are typed in one box: show a "trips" error there too
  const err = (f: string) => errors[`${index}:${f}`] ?? (ut === "containers" && f === "units" ? errors[`${index}:trips`] : undefined);
  const ut = line.unit_type;
  const autoLoads = ut === "bags" && !line.tripsTyped ? loadsForBags(parseNum(line.units) ?? 0) : null;
  const bagsWarn =
    ut === "bags" ? bagsPerLoadWarning(parseNum(line.units), autoLoads ?? parseNum(line.trips)) : null;

  const num = (
    field: "trips" | "units" | "weight_t",
    label: string,
    opts: { hint?: string; warn?: string | null; value?: string; decimal?: boolean } = {},
  ) => (
    <div>
      <label htmlFor={`${id}-${field}`} className="label">
        {label}
      </label>
      <input
        id={`${id}-${field}`}
        className={`input text-lg ${err(field) ? "border-red-500" : ""}`}
        inputMode={opts.decimal ? "decimal" : "numeric"}
        autoComplete="off"
        value={opts.value ?? line[field]}
        onChange={(e) => onChange(field === "trips" ? { trips: e.target.value, tripsTyped: true } : { [field]: e.target.value })}
      />
      {opts.warn && !err(field) && <p className="mt-1 text-xs font-medium text-amber-700">{opts.warn}</p>}
      {opts.hint && !opts.warn && !err(field) && <p className="mt-1 text-xs text-slate-500">{opts.hint}</p>}
      {err(field) && <p className="mt-1 text-sm text-red-700">{err(field)}</p>}
    </div>
  );

  const text = (field: "container_no" | "dn_or_gate_pass" | "remarks", label: string) => (
    <div>
      <label htmlFor={`${id}-${field}`} className="label">
        {label}
      </label>
      <input
        id={`${id}-${field}`}
        className={`input ${err(field) ? "border-red-500" : ""}`}
        autoComplete="off"
        autoCapitalize={field === "remarks" ? "sentences" : "characters"}
        value={line[field]}
        onChange={(e) => onChange({ [field]: e.target.value })}
      />
      {err(field) && <p className="mt-1 text-sm text-red-700">{err(field)}</p>}
    </div>
  );

  return (
    <fieldset className="rounded-lg border border-slate-200 bg-slate-50 p-3">
      <legend className="flex w-full items-center justify-between px-1 text-xs font-semibold tracking-wide text-slate-500 uppercase">
        {count > 1 ? `Line ${index + 1}` : "Trips"}
      </legend>
      {count > 1 && (
        <div className="-mt-1 mb-2 text-right">
          <button type="button" className="text-sm text-red-700" onClick={onRemove}>
            Remove line
          </button>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        {ut === "containers" && num("units", "Containers (= trips)", { value: line.units || line.trips, hint: "0 = NIL" })}
        {ut === "coils" && (
          <>
            {num("trips", "Trips", { hint: "0 = NIL" })}
            {num("units", "Coils")}
          </>
        )}
        {ut === "bags" && (
          <>
            {num("units", "Bags")}
            {num("trips", "Loads (trips)", {
              value: autoLoads != null ? (line.units ? String(autoLoads) : "") : line.trips,
              hint: autoLoads != null ? "Worked out from bags; change it if the gate passes say otherwise" : undefined,
              warn: bagsWarn,
            })}
          </>
        )}
        {!ut && num("trips", "Trips", { hint: "0 = NIL" })}
        {num("weight_t", "Weight (t)", { decimal: true })}
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {text("dn_or_gate_pass", "DN / gate pass")}
        {ut === "containers" && text("container_no", "Container no.")}
      </div>
      {line.arrivedFrom ? (
        <p className="mt-3 rounded-lg bg-sky-50 px-3 py-2 text-sm text-sky-950">🚚 Arrived this shift · left {line.arrivedFrom}</p>
      ) : (
        <label className="mt-3 flex items-start gap-2 rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm">
          <input
            type="checkbox"
            className="mt-0.5 h-5 w-5 shrink-0"
            checked={!!line.on_road}
            onChange={(e) => onChange({ on_road: e.target.checked })}
          />
          <span>
            <span className="font-medium">Still on the road</span> (hasn&apos;t reached the destination yet)
            <span className="block text-xs text-slate-600">
              It counts 0 now and shows on the next shifts until someone taps Arrived. It counts in the shift it arrives.
            </span>
            {err("on_road") && <span className="block text-sm text-red-700">{err("on_road")}</span>}
          </span>
        </label>
      )}
      {isNilLine(line) ? (
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
          <ReasonPicker
            label={linePayload(line).units ? "0 trips: why? (e.g. still loading or offloading)" : "NIL: why didn't the truck work?"}
            options={NIL_REASONS}
            value={line.nil_reason ?? ""}
            note={line.remarks}
            noteLabel="Remarks (optional)"
            onChange={(v) => onChange({ nil_reason: v.reason as TripLineDraft["nil_reason"], remarks: v.note })}
            error={err("nil_reason") ?? err("remarks")}
          />
        </div>
      ) : (
        <div className="mt-3">{text("remarks", "Remarks")}</div>
      )}
    </fieldset>
  );
}
