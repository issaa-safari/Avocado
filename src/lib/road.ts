import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { formatDate } from "./dates";
import { shiftKey, shiftName, type RoadTrip } from "./shift";

/**
 * Trips that were on the road during this shift but are not lines of it: still on the road from an
 * earlier shift (arrivedIn = null), or on the road through it and arrived in a later shift.
 * Same rule as app.unreported_trucks: a truck on the road counts as reported.
 */
export async function roadDuring(sb: SupabaseClient, base: string, date: string, shift: string): Promise<RoadTrip[]> {
  const here = shiftKey(date, shift);
  const num = (v: unknown) => (v == null ? null : Number(v));
  const [open, arrived] = await Promise.all([
    sb.rpc("road_trips", { p_base: base }),
    sb
      .from("trip_lines")
      .select("id, truck_id, started_date, started_shift, date, shift, trips, units, unit_type, container_no, dn_or_gate_pass, weight_t, remarks")
      .eq("base_id", base)
      .not("arrived_at", "is", null)
      .lte("started_date", date)
      .gte("date", date),
  ]);
  const out: RoadTrip[] = [];
  for (const t of (open.data ?? []) as RoadTrip[])
    if (shiftKey(t.started_date, t.started_shift) < here) out.push({ ...t, units: num(t.units), weight_t: num(t.weight_t), arrived_in: null });
  for (const t of arrived.data ?? []) {
    const left = shiftKey(t.started_date as string, t.started_shift as string);
    const came = shiftKey(t.date as string, t.shift as string);
    if (left <= here && came > here)
      out.push({
        id: t.id,
        truck_id: t.truck_id,
        plate: "",
        started_date: t.started_date as string,
        started_shift: t.started_shift as string,
        trips: t.trips,
        units: num(t.units),
        unit_type: t.unit_type,
        container_no: t.container_no,
        dn_or_gate_pass: t.dn_or_gate_pass,
        weight_t: num(t.weight_t),
        remarks: t.remarks,
        client: null,
        arrived_in: `${formatDate(t.date as string)} ${shiftName(t.shift as string).toLowerCase()}`,
      });
  }
  return out;
}
