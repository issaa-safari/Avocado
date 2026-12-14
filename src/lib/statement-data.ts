// Loads a client's waiting-time statement for a month (server side).
import type { createClient } from "./supabase/server";
import { monthRange, waitingRows } from "./gps-data";
import type { Statement } from "./statement";

type Supabase = Awaited<ReturnType<typeof createClient>>;

export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
/** "all" = every customer site, linked to a client or not */
export const ALL_SITES = "all";

export async function loadStatement(
  supabase: Supabase,
  opts: { client: string; month: string; by: string },
): Promise<Statement | null> {
  const { from, to } = monthRange(opts.month);
  let name = "All customer sites";
  let free: number | null = null;
  if (opts.client !== ALL_SITES) {
    const { data } = await supabase.from("clients").select("name, free_hours").eq("id", opts.client).maybeSingle();
    if (!data) return null;
    name = data.name;
    free = Number(data.free_hours);
  }
  const rows = await waitingRows(supabase, { from, to, clientId: opts.client === ALL_SITES ? null : opts.client });
  return { client: name, month: opts.month, freeHours: free, rows, generatedAt: new Date().toISOString(), generatedBy: opts.by };
}
