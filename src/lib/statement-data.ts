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
  const all = opts.client === ALL_SITES;
  // a client's statement: only visits charged to it (each visit counts once, for one client)
  const visits = await waitingRows(supabase, { from, to, clientId: all ? null : opts.client });
  const rows = visits.filter((r) => r.role === "site");
  const queue = visits.filter((r) => r.role === "queue");
  return { client: name, month: opts.month, freeHours: free, rows, queue, all, generatedAt: new Date().toISOString(), generatedBy: opts.by };
}
