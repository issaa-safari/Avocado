"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { BusyEntry, JobDraft, MasterData, Option } from "@/lib/allocation";
import type { LoggedChange } from "@/lib/allocation-changes";
import { formatDate } from "@/lib/dates";
import { AllocationForm } from "./allocation-form";
import { SavedView } from "./saved-view";

export type ScreenProps = {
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
  cancelledId: string | null;
  changes: LoggedChange[];
  saved: { at: string; by: string | null } | null;
  /** when the allocation PDF was last made for this day (null = never) */
  lastSharedAt: string | null;
  copyFrom?: { label: string; jobs: JobDraft[] };
};

const WEEKDAY = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" });

/** The day's allocation: saved and locked (read-only) once saved; "Change" to amend. */
export function AllocationScreen(props: ScreenProps) {
  const router = useRouter();
  const hasSaved = props.initialJobs.length > 0;
  const [editing, setEditing] = useState(!hasSaved);
  const baseName = props.bases.find((b) => b.id === props.base)?.label ?? props.base;
  const weekday = WEEKDAY.format(new Date(`${props.date}T00:00:00Z`));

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
            onChange={(e) => e.target.value && router.push(`/allocation?date=${e.target.value}&base=${props.base}`)}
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
              onChange={(e) => router.push(`/allocation?date=${props.date}&base=${e.target.value}`)}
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
        {baseName}
        {props.date === props.today ? " · today" : ""}
      </p>

      {hasSaved && !editing ? (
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
