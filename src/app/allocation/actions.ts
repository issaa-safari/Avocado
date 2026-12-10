"use server";
import { revalidatePath } from "next/cache";
import { requirePerm } from "@/lib/auth";
import type { MasterKind, SavePayload, SaveResult } from "@/lib/allocation";
import { closestPlates, normalizePlate, plateWarning } from "@/lib/plates";
import { createClient } from "@/lib/supabase/server";

export async function saveAllocations(payload: SavePayload): Promise<SaveResult> {
  await requirePerm("allocation.edit");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("save_allocations", { p: payload });
  if (error) return { ok: false, errors: [{ code: "server", message: `Could not save: ${error.message}` }] };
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
