import type { StillOutAnswer, StillOutAsk } from "./progress";
// Types shared by the allocation page (server) and form (browser).

export type Option = { id: string; label: string };
export type TruckOption = Option & {
  base_id: string | null;
  usual_driver_id: string | null;
  usual_trailer_id: string | null;
  /** linked to a GPS unit in Wialon (missing = no) */
  gps?: boolean;
};
export type DriverOption = Option & { first_name_only: boolean };

/** A site (Wialon geofence) a job can go to, with the clients linked to it. */
export type SiteOption = { id: number; label: string; client_ids: string[]; place_ids: string[] };

export type MasterData = {
  trucks: TruckOption[];
  trailers: Option[];
  drivers: DriverOption[];
  clients: Option[];
  places: Option[];
  jobTypes: Option[];
  cargoTypes: Option[];
  statuses: Option[];
  /** exact sites for "To" (Stage 2) */
  sites?: SiteOption[];
  /** open Job Files per cargo owner (client id) */
  ownerFiles?: Record<string, number>;
  /** Stage 2B: problems a truck can have (fuel, repair, breakdown, standby) */
  problems?: Option[];
  /** Stage 2B: the statuses a job can have (the steps and Completed), in order */
  jobStatusIds?: string[];
};

export type MasterKind = "truck" | "trailer" | "driver" | "client" | "place" | "cargo_type";

export type LineDraft = {
  key: string;
  id?: string;
  truck_id: string | null;
  trailer_id: string | null;
  driver_id: string | null;
  remarks: string;
  /** The truck's own status; null / missing = the job's status. */
  status_id?: string | null;
  /** screen only: driver / trailer filled from the truck's latest Ethos trip (staff confirm) */
  crew?: { driver?: boolean; trailer?: boolean; trip: string | null; day: string | null } | null;
  /** screen only: after saving, make this driver / trailer the truck's usual one where none is saved */
  save_usual?: boolean;
};

/** An open Job File as the allocation screen sees it: names only, no billing. */
export type JobFileInfo = {
  name: string;
  payer: string | null;
  consignee: string | null;
  owner_ids: string[];
  owner_names: string | null;
  bl_number: string | null;
  containers: string | null;
  description: string | null;
  job_location: string | null;
  created: string | null;
  used_days: number;
};

export type JobFileState = "none_yet" | "not_sure";

/** Stage 2 details of a job, saved by save_allocation_plan. */
export type JobDetails = {
  client_unknown: boolean;
  instruction_by: string;
  site_ids: number[];
  /** the Job File of every truck; null = none; left out = the trucks keep their own (they differ) */
  job_file?: string | null;
  /** why there is no Job File; left out = the trucks keep their own */
  job_file_state?: JobFileState | null;
  /** screen only */
  file_info?: JobFileInfo | null;
};

export type JobDraft = {
  key: string;
  id?: string;
  removed?: boolean;
  job_type_id: string | null;
  status_id: string | null;
  client_id: string | null;
  vessel: string;
  cargo_type_id: string | null;
  from_place_id: string | null;
  to_place_id: string | null;
  note: string;
  trucks: LineDraft[];
  details?: JobDetails;
};

/** Who already has a truck / driver / trailer today on another base's list (or another saved job). */
export type BusyEntry = { truck_id: string; driver_id: string | null; trailer_id: string | null; label: string; job_id: string };

export type SaveError = {
  job?: number;
  row?: number;
  field?: "job" | "job_type" | "truck" | "driver" | "trailer" | "reason" | "status";
  code: string;
  /** reason errors: the allocation line id, or job:<id> */
  key?: string;
  message: string;
  can_move?: boolean;
  truck_id?: string;
};
export type SaveResult =
  | { ok: true; job_ids: string[]; replaced: number }
  | { ok: false; errors: SaveError[]; still_out?: StillOutAsk[] };

export type SavePayload = {
  date: string;
  base_id: string;
  /** "day" (whole day) or a shift's allocation */
  slot?: string;
  confirm_moves: string[];
  reasons: Record<string, { reason: string; note: string }>;
  /** Stage 2B: what happened to trucks still out from an earlier day, by their earlier line id */
  still_out?: Record<string, StillOutAnswer>;
  jobs: (Omit<JobDraft, "key" | "trucks" | "details"> & { trucks: Omit<LineDraft, "key">[]; details?: Omit<JobDetails, "file_info"> })[];
};

let n = 0;
export const newKey = () => `k${Date.now().toString(36)}${(n++).toString(36)}`;

export const emptyLine = (): LineDraft => ({ key: newKey(), truck_id: null, trailer_id: null, driver_id: null, remarks: "" });

export const emptyDetails = (): JobDetails => ({ client_unknown: false, instruction_by: "", site_ids: [], job_file: null, job_file_state: null });

export const emptyJob = (statusId: string | null): JobDraft => ({
  key: newKey(),
  job_type_id: null,
  status_id: statusId,
  client_id: null,
  vessel: "",
  cargo_type_id: null,
  from_place_id: null,
  to_place_id: null,
  note: "",
  trucks: [emptyLine()],
  details: emptyDetails(),
});

/** Payload for public.save_allocations. Index i in `jobs` = index in the server's error list. */
export function buildPayload(
  date: string,
  base: string,
  jobs: JobDraft[],
  moves: string[],
  reasons: Record<string, { reason: string; note: string }> = {},
  slot = "day",
  stillOut?: Record<string, StillOutAnswer>,
): SavePayload {
  return {
    date,
    base_id: base,
    slot,
    confirm_moves: moves,
    reasons,
    ...(stillOut && Object.keys(stillOut).length ? { still_out: stillOut } : {}),
    jobs: jobs
      .filter((j) => j.id || !j.removed)
      .map((job) => {
        const { trucks, details, ...j } = omitKey(job);
        const lines = j.removed
          ? []
          : trucks.map((l) => {
              const line: Omit<LineDraft, "key"> = omitKey(l);
              delete line.crew;
              delete line.save_usual;
              return line;
            });
        if (!details) return { ...j, trucks: lines };
        const d: JobDetails = { ...details, instruction_by: details.instruction_by.trim() };
        delete d.file_info;
        return { ...j, trucks: lines, details: d };
      }),
  };
}

function omitKey<T extends { key: string }>(o: T): Omit<T, "key"> {
  const copy: Partial<T> = { ...o };
  delete copy.key;
  return copy as Omit<T, "key">;
}
