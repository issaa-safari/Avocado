"use server";
import { revalidatePath } from "next/cache";
import { requirePerm } from "@/lib/auth";
import type { JobFileInfo, JobFileState, MasterKind, SavePayload, SaveResult } from "@/lib/allocation";
import { closestPlates, normalizePlate, plateWarning } from "@/lib/plates";
import { createClient } from "@/lib/supabase/server";

export async function saveAllocations(payload: SavePayload): Promise<SaveResult> {
  await requirePerm("allocation.edit");
  const supabase = await createClient();
  // save_allocations plus each job's sites, "client not known" and Job File, in one transaction
  const { data, error } = await supabase.rpc("save_allocation_plan", { p: payload });
  if (error) {
    // the database's own rules (e.g. another owner's Job File) come back as plain sentences
    const message = error.code === "23514" && !/violates check constraint/.test(error.message) ? error.message : `Could not save: ${error.message}`;
    return { ok: false, errors: [{ code: "server", message }] };
  }
  const result = data as SaveResult;
  if (result.ok) revalidatePath("/allocation");
  return result;
}

/** One tap: move a job to its next status (cancelling goes through the save, with a reason). */
export async function setJobStatus(jobId: string, statusId: string): Promise<{ ok: boolean; error?: string }> {
  await requirePerm("allocation.edit");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("set_job_status", { p_job: jobId, p_status: statusId });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/allocation");
  return data as { ok: boolean; error?: string };
}

/** One tap: one truck's own status (null = back to the job's status). */
export async function setTruckStatus(lineId: string, statusId: string | null): Promise<{ ok: boolean; error?: string }> {
  await requirePerm("allocation.edit");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("set_truck_status", { p_line: lineId, p_status: statusId });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/allocation");
  return data as { ok: boolean; error?: string };
}

/** Stage 2B: a truck's step (the next one, or a correction with a time and a reason). */
export async function setTruckStep(
  lineId: string,
  step: string,
  at: string | null = null,
  reason: string | null = null,
): Promise<{ ok: boolean; error?: string; needs_reason?: boolean }> {
  await requirePerm("allocation.edit");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("set_truck_step", { p_line: lineId, p_step: step, p_at: at, p_reason: reason });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/allocation");
  revalidatePath("/shift");
  return data as { ok: boolean; error?: string; needs_reason?: boolean };
}

/** Stage 2B: a problem on the truck (fuel, repair, breakdown, standby); null clears it. The step stays. */
export async function setTruckProblem(lineId: string, statusId: string | null): Promise<{ ok: boolean; error?: string }> {
  await requirePerm("allocation.edit");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("set_truck_problem", { p_line: lineId, p_status: statusId });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/allocation");
  revalidatePath("/shift");
  return data as { ok: boolean; error?: string };
}

export type JobFileHit = { name: string; customer_name: string | null; consignee: string | null; bl_number: string | null; job_location: string | null; created: string | null };

/** Open Job Files (Ethos Sales Orders) by number, customer, consignee or BL. Nothing else from Ethos. */
export async function searchJobFiles(q: string): Promise<{ ok: boolean; items: JobFileHit[]; error?: string }> {
  await requirePerm("allocation.edit", "job_control");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("job_file_search", { p_q: q.slice(0, 60) });
  if (error) return { ok: false, items: [], error: error.message };
  return { ok: true, items: (data ?? []) as JobFileHit[] };
}

/** Set or clear the Job File of one truck, or of every truck on its job. Logged in the change log. */
export async function setJobFile(lineId: string, jobFile: string | null, wholeJob: boolean): Promise<{ ok: boolean; error?: string; changed?: number }> {
  await requirePerm("allocation.edit", "job_control");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("set_job_file", { p_line: lineId, p_job_file: jobFile, p_whole_job: wholeJob });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/allocation");
  return data as { ok: boolean; error?: string; changed?: number };
}

/** A truck that reported trips but wasn't allocated: add it to a job of that day. */
export async function addTruckToJob(jobId: string, truckId: string): Promise<{ ok: boolean; error?: string; linked?: number }> {
  await requirePerm("allocation.edit");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("add_truck_to_job", { p_job: jobId, p_truck: truckId });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/allocation");
  revalidatePath("/shift");
  return data as { ok: boolean; error?: string; linked?: number };
}

export type AddResult =
  | { ok: true; item: { id: string; label: string; [k: string]: unknown }; existed?: boolean }
  | { ok: false; error: string }
  | { ok: false; confirm: { warning: string | null; suggestions: { id: string; label: string }[] } };

const NAME_TABLE = { client: "clients", place: "places", cargo_type: "cargo_types" } as const;

/**
 * Add a value to master data while entering work. Staff-added rows are marked
 * added_by_staff by the database. Trucks/trailers: if the plate looks wrong or is
 * close to an existing plate, returns `confirm` first (rule 6).
 */
export async function addMaster(kind: MasterKind, raw: string, confirmed = false): Promise<AddResult> {
  const profile = await requirePerm("allocation.edit", "shift.enter", "master_data");
  const supabase = await createClient();
  const text = raw.trim().replace(/\s+/g, " ");
  if (!text) return { ok: false, error: "Type something first." };

  if (kind === "truck" || kind === "trailer") {
    const table = kind === "truck" ? "trucks" : "trailers";
    const plate = normalizePlate(text);
    if (plate.length < 3 || plate.length > 12) return { ok: false, error: "That plate doesn't look right." };
    const { data: all, error } = await supabase.from(table).select("id, plate, active");
    if (error) return { ok: false, error: error.message };
    const existing = all?.find((t) => t.plate === plate);
    if (existing) return { ok: true, existed: true, item: { id: existing.id, label: existing.plate } };
    if (!confirmed) {
      const near = closestPlates(plate, (all ?? []).map((t) => t.plate));
      const warning = plateWarning(plate, kind);
      if (near.length || warning) {
        return {
          ok: false,
          confirm: {
            warning,
            suggestions: near.map((p) => {
              const t = all!.find((x) => x.plate === p)!;
              return { id: t.id, label: t.plate };
            }),
          },
        };
      }
    }
    const { data, error: insErr } =
      kind === "truck"
        ? await supabase.from("trucks").insert({ plate, base_id: profile.base_id }).select("id, plate").single()
        : await supabase.from("trailers").insert({ plate }).select("id, plate").single();
    if (insErr) return { ok: false, error: insErr.message };
    return {
      ok: true,
      item:
        kind === "truck"
          ? { id: data.id, label: data.plate, base_id: profile.base_id, usual_driver_id: null, usual_trailer_id: null }
          : { id: data.id, label: data.plate },
    };
  }

  if (kind === "driver") {
    const { data: all } = await supabase.from("drivers").select("id, full_name, first_name_only");
    const same = all?.find((d) => d.full_name.trim().toLowerCase().replace(/\s+/g, " ") === text.toLowerCase());
    if (same) return { ok: true, existed: true, item: { id: same.id, label: same.full_name, first_name_only: same.first_name_only } };
    if (!text.includes(" ") && !confirmed) {
      return {
        ok: false,
        confirm: {
          warning: `"${text}" is only a first name. Add the surname so drivers aren't mixed up?`,
          suggestions: (all ?? [])
            .filter((d) => d.full_name.toLowerCase().startsWith(text.toLowerCase() + " "))
            .slice(0, 3)
            .map((d) => ({ id: d.id, label: d.full_name })),
        },
      };
    }
    const { data, error } = await supabase
      .from("drivers")
      .insert({ full_name: text, base_id: profile.base_id })
      .select("id, full_name, first_name_only")
      .single();
    if (error) return { ok: false, error: error.message };
    return { ok: true, item: { id: data.id, label: data.full_name, first_name_only: data.first_name_only } };
  }

  const table = NAME_TABLE[kind];
  const name = kind === "cargo_type" ? text : text.toUpperCase();
  const { data: all } = await supabase.from(table).select("id, name");
  const same = all?.find((x) => x.name.toUpperCase().replace(/\s+/g, " ").trim() === name.toUpperCase());
  if (same) return { ok: true, existed: true, item: { id: same.id, label: same.name } };
  const { data, error } = await supabase.from(table).insert({ name }).select("id, name").single();
  if (error) return { ok: false, error: error.message };
  return { ok: true, item: { id: data.id, label: data.name } };
}

/** Open Job Files: one search box (Job File, owner, payer, consignee, BL, container, description), or one owner's. */
export async function jobFileFind(q: string, clientId: string | null): Promise<{ ok: boolean; items: JobFileInfo[]; error?: string }> {
  await requirePerm("allocation.edit", "job_control");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("job_file_find", { p_q: q.slice(0, 60), p_client: clientId });
  if (error) return { ok: false, items: [], error: error.message };
  return { ok: true, items: ((data ?? []) as JobFileInfo[]).map((f) => ({ ...f, owner_ids: f.owner_ids ?? [] })) };
}

export type CrewSuggestion = {
  truck_id: string;
  driver_id: string | null;
  driver_from: "usual" | "ethos" | null;
  trailer_id: string | null;
  trailer_from: "usual" | "ethos" | null;
  trip_name: string | null;
  trip_date: string | null;
};

/** Driver and trailer for trucks: the usual ones, else those of the truck's latest Ethos trip. */
export async function truckCrew(truckIds: string[]): Promise<CrewSuggestion[]> {
  await requirePerm("allocation.edit");
  if (!truckIds.length) return [];
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("truck_crew_suggestions", { p_trucks: truckIds.slice(0, 200) });
  if (error) return [];
  return (data ?? []) as CrewSuggestion[];
}

/** "Save as usual": only where the truck has no usual driver / trailer yet. */
export async function setUsualCrew(truckId: string, driverId: string | null, trailerId: string | null): Promise<{ ok: boolean; error?: string }> {
  await requirePerm("allocation.edit");
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_usual_crew", { p_truck: truckId, p_driver: driverId, p_trailer: trailerId });
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

/** Why a truck has no Job File (null clears it), for one truck or every truck on its job. */
export async function setJobFileState(lineId: string, state: JobFileState | null, wholeJob: boolean): Promise<{ ok: boolean; error?: string }> {
  await requirePerm("allocation.edit", "job_control");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("set_job_file_state", { p_line: lineId, p_state: state, p_whole_job: wholeJob });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/allocation");
  return data as { ok: boolean; error?: string };
}

export type NoteOption = {
  kind: "note" | "trip";
  name: string;
  plate: string | null;
  this_truck: boolean | null;
  day: string | null;
  slip: string | null;
  status: string;
  hidden_reason: string | null;
  picked: boolean;
};

/** Delivery notes and trips on a truck's Job File (this truck's first); all = with the hidden ones and why. */
export async function lineNoteOptions(lineId: string, all: boolean): Promise<{ ok: boolean; items: NoteOption[]; error?: string }> {
  await requirePerm("allocation.view", "allocation.edit");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("line_note_options", { p_line: lineId, p_all: all });
  if (error) return { ok: false, items: [], error: error.message };
  return { ok: true, items: (data ?? []) as NoteOption[] };
}

/** Pick (or unpick) a delivery note / trip for a truck. Optional at allocation. */
export async function setNotePick(lineId: string, kind: "note" | "trip", name: string, on: boolean): Promise<{ ok: boolean; error?: string }> {
  await requirePerm("allocation.edit");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("set_note_pick", { p_line: lineId, p_kind: kind, p_name: name, p_on: on });
  if (error) return { ok: false, error: error.message };
  return data as { ok: boolean; error?: string };
}
