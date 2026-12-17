"use server";
import { revalidatePath } from "next/cache";
import { requirePerm } from "@/lib/auth";
import { TRIP_LINE_COLUMNS, savedLine, type SavedTripLine, type TripSavePayload, type TripSaveResult } from "@/lib/shift";
import { createClient } from "@/lib/supabase/server";

/** Save one truck's lines for a shift; the database enforces the rules. */
export async function saveTripLines(payload: TripSavePayload): Promise<TripSaveResult> {
  await requirePerm("shift.enter");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("save_trip_lines", { p: payload });
  if (error) return { ok: false, errors: [{ code: "server", message: `Could not save: ${error.message}` }] };
  const r = data as
    | { ok: true; line_ids: string[]; trips: number; units: number | null; on_allocation: boolean }
    | { ok: false; errors: TripSaveResult extends { errors: infer E } ? E : never };
  if (!r.ok) return r;

  // send back what was stored (numbers normalised by the database), in order
  let lines: SavedTripLine[] = [];
  if (r.line_ids.length) {
    const { data: rows } = await supabase.from("trip_lines").select(TRIP_LINE_COLUMNS).in("id", r.line_ids);
    lines = r.line_ids
      .map((id) => rows?.find((x) => x.id === id))
      .filter((x): x is NonNullable<typeof x> => !!x)
      .map((x) => savedLine(x));
  }
  return { ok: true, trips: r.trips, units: r.units == null ? null : Number(r.units), on_allocation: r.on_allocation, lines };
}

export type CloseResult = { ok: true } | { ok: false; error: string; missing?: string[] };

/** Close the shift report: every allocated truck must have trips or a NIL reason. */
export async function closeShift(date: string, base: string, shift: string): Promise<CloseResult> {
  await requirePerm("shift.close");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("close_shift", { p_date: date, p_base: base, p_shift: shift });
  if (error) return { ok: false, error: `Could not close: ${error.message}` };
  const r = data as { ok: boolean; error?: string; missing?: string[] };
  if (!r.ok) return { ok: false, error: r.error ?? "Could not close.", missing: r.missing };
  revalidatePath("/shift");
  return { ok: true };
}

/** Reopen a closed shift report (needs the Reopen permission for the base), with a reason. */
export async function reopenShift(date: string, base: string, shift: string, reason: string): Promise<{ ok: true } | { ok: false; error: string }> {
  await requirePerm("shift.reopen");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("reopen_shift", { p_date: date, p_base: base, p_shift: shift, p_reason: reason });
  if (error) return { ok: false, error: `Could not reopen: ${error.message}` };
  const r = data as { ok: boolean; error?: string };
  if (!r.ok) return { ok: false, error: r.error ?? "Could not reopen." };
  revalidatePath("/shift");
  return { ok: true };
}

/** A trip that was on the road has arrived: it counts in this shift. */
export async function markArrived(lineId: string, date: string, base: string, shift: string): Promise<{ ok: true } | { ok: false; error: string }> {
  await requirePerm("shift.enter");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("mark_trip_arrived", { p_line: lineId, p_date: date, p_base: base, p_shift: shift });
  if (error) return { ok: false, error: `Could not save: ${error.message}` };
  const r = data as { ok: boolean; error?: string };
  if (!r.ok) return { ok: false, error: r.error ?? "Could not save." };
  revalidatePath("/shift");
  return { ok: true };
}
