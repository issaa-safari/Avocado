"use server";
import { requireRole } from "@/lib/auth";
import { TRIP_LINE_COLUMNS, type SavedTripLine, type TripSavePayload, type TripSaveResult } from "@/lib/shift";
import { createClient } from "@/lib/supabase/server";

/** Save one truck's lines for a shift; the database enforces the rules. */
export async function saveTripLines(payload: TripSavePayload): Promise<TripSaveResult> {
  await requireRole("admin", "dispatcher", "clerk");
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
      .map((x) => ({ ...x, units: x.units == null ? null : Number(x.units), weight_t: x.weight_t == null ? null : Number(x.weight_t) }) as SavedTripLine);
  }
  return { ok: true, trips: r.trips, units: r.units == null ? null : Number(r.units), on_allocation: r.on_allocation, lines };
}
