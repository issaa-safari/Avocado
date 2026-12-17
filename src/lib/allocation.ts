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

export type MasterData = {
  trucks: TruckOption[];
  trailers: Option[];
  drivers: DriverOption[];
  clients: Option[];
  places: Option[];
  jobTypes: Option[];
  cargoTypes: Option[];
  statuses: Option[];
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
export type SaveResult = { ok: true; job_ids: string[]; replaced: number } | { ok: false; errors: SaveError[] };

export type SavePayload = {
  date: string;
  base_id: string;
  /** "day" (whole day) or a shift's allocation */
  slot?: string;
  confirm_moves: string[];
  reasons: Record<string, { reason: string; note: string }>;
  jobs: (Omit<JobDraft, "key" | "trucks"> & { trucks: Omit<LineDraft, "key">[] })[];
};

let n = 0;
export const newKey = () => `k${Date.now().toString(36)}${(n++).toString(36)}`;

export const emptyLine = (): LineDraft => ({ key: newKey(), truck_id: null, trailer_id: null, driver_id: null, remarks: "" });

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
});

/** Payload for public.save_allocations. Index i in `jobs` = index in the server's error list. */
export function buildPayload(
  date: string,
  base: string,
  jobs: JobDraft[],
  moves: string[],
  reasons: Record<string, { reason: string; note: string }> = {},
  slot = "day",
): SavePayload {
  return {
    date,
    base_id: base,
    slot,
    confirm_moves: moves,
    reasons,
    jobs: jobs
      .filter((j) => j.id || !j.removed)
      .map((job) => {
        const { trucks, ...j } = omitKey(job);
        return { ...j, trucks: j.removed ? [] : trucks.map(omitKey) };
      }),
  };
}

function omitKey<T extends { key: string }>(o: T): Omit<T, "key"> {
  const copy: Partial<T> = { ...o };
  delete copy.key;
  return copy as Omit<T, "key">;
}
