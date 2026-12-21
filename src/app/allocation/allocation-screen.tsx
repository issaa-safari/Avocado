"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { BusyEntry, JobDraft, MasterData, Option } from "@/lib/allocation";
import type { LoggedChange } from "@/lib/allocation-changes";
import { formatDate } from "@/lib/dates";
import { SLOTS, slotLabel, type Slot } from "@/lib/shift";
import { GpsFlagsPanel, type AllocationGpsFlags } from "@/components/gps";
import type { GpsInfo } from "@/lib/gps";
import type { TruckProgress } from "@/lib/progress";
import { AllocationForm } from "./allocation-form";
import { SavedView } from "./saved-view";
import { StillOutSection } from "./still-out";

export type ScreenProps = {
  date: string;
  /** whole day, or one shift's allocation (Mombasa) */
  slot: Slot;
  /** bases with shifts: the allocations this day already has (null = no shift picker) */
  slots: Slot[] | null;
  today: string;
  minDate?: string;
  maxDate?: string;
  base: string;
  bases: Option[];
  canPickBase: boolean;
  /** permission "Enter and change allocations" (else view only) */
  canEdit: boolean;
  /** permission "Reports" (make the PDF) */
  canReport: boolean;
  /** may set Job Files (allocation.edit or job_control) */
  canJobFile?: boolean;
  /** Job File per allocation line id */
  jobFiles?: Record<string, string | null>;
  /** why a line has no Job File, by allocation line id */
  jobFileStates?: Record<string, "none_yet" | "not_sure" | null>;
  master: MasterData;
  initialJobs: JobDraft[];
  busy: BusyEntry[];
  defaultStatusId: string | null;
  cancelledId: string | null;
  changes: LoggedChange[];
  saved: { at: string; by: string | null } | null;
  /** when the allocation PDF was last made for this day (null = never) */
  lastSharedAt: string | null;
  copyFrom?: { label: string; jobs: JobDraft[] };
  /** GPS per truck id: km that day, last position today */
  gps?: Record<string, GpsInfo>;
  gpsFlags?: AllocationGpsFlags;
  gpsUpdated?: string | null;
  /** Stage 2B: each truck's steps, by allocation line id */
  progress?: Record<string, TruckProgress>;
  /** Stage 2B: trucks that left on an earlier day and are not back */
  stillOut?: TruckProgress[];
};

const WEEKDAY = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" });

/** The day's allocation: saved and locked (read-only) once saved; "Change" to amend. */
export function AllocationScreen(props: ScreenProps) {
  const router = useRouter();
  const hasSaved = props.initialJobs.length > 0;
  const [editing, setEditing] = useState(!hasSaved && props.canEdit);
  const baseName = props.bases.find((b) => b.id === props.base)?.label ?? props.base;
  const weekday = WEEKDAY.format(new Date(`${props.date}T00:00:00Z`));
  const go = (q: { date?: string; base?: string; slot?: Slot }) => {
    const params = new URLSearchParams({ date: q.date ?? props.date, base: q.base ?? props.base });
    if (q.slot) params.set("slot", q.slot);
    router.push(`/allocation?${params}`);
  };

  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-4 pt-4 pb-32">
      <h1 className="text-xl font-bold">Allocation</h1>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <div className="min-w-40 flex-1">
          <label className="label" htmlFor="alloc-date">
            Date <span className="font-normal text-slate-500">· {weekday} {formatDate(props.date)}</span>
          </label>
          <input
            id="alloc-date"
            type="date"
            className="input py-2"
            value={props.date}
            min={props.minDate}
            max={props.maxDate}
            onChange={(e) => e.target.value && go({ date: e.target.value })}
          />
        </div>
        {props.canPickBase && (
          <div className="min-w-32 flex-1">
            <label className="label" htmlFor="alloc-base">
              Base
            </label>
            <select
              id="alloc-base"
              className="input py-2"
              value={props.base}
              onChange={(e) => go({ base: e.target.value })}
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
      {props.slots && (
        <div className="mt-3">
          <div className="grid grid-cols-4 gap-1" role="group" aria-label="Allocation for">
            {SLOTS.map((sl) => (
              <button
                key={sl}
                type="button"
                aria-pressed={sl === props.slot}
                className={`rounded-lg border px-2 py-2 text-sm font-semibold ${sl === props.slot ? "border-brand-700 bg-brand-700 text-white" : "border-slate-300 bg-white"}`}
                onClick={() => sl !== props.slot && go({ slot: sl })}
              >
                {sl === "day" ? "Whole day" : sl}
                {props.slots!.includes(sl) && <span aria-label=" (allocated)"> ✓</span>}
              </button>
            ))}
          </div>
          <p className="mt-1 text-xs text-slate-500">
            One allocation for the whole day, or a new one before each shift. A shift without its own allocation works to
            the whole day&apos;s, else the shift before.
          </p>
        </div>
      )}
      <p className="mt-1 text-sm text-slate-600">
        {baseName}
        {props.slots ? ` · ${slotLabel(props.slot)}` : ""}
        {props.date === props.today ? " · today" : ""}
      </p>

      {props.gpsFlags && props.date <= props.today && <GpsFlagsPanel flags={props.gpsFlags} updatedLabel={props.gpsUpdated ?? null} />}

      {props.date >= props.today && <StillOutSection rows={props.stillOut ?? []} problems={props.master.problems ?? []} canEdit={props.canEdit} />}

      {!props.canEdit && !hasSaved ? (
        <p className="card mt-4 text-slate-600">No allocation saved for this day yet.</p>
      ) : hasSaved && !editing ? (
        <SavedView {...props} baseName={baseName} dayLabel={`${weekday} ${formatDate(props.date)}`} onAmend={() => setEditing(true)} />
      ) : (
        <AllocationForm
          {...props}
          onCancel={hasSaved ? () => setEditing(false) : undefined}
          copyFrom={hasSaved ? undefined : props.copyFrom}
        />
      )}
    </main>
  );
}
