import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { likeTerm, type Cell, type HistoryFilters } from "./history";

export const PAGE_ROWS = 200;
export const EXPORT_LIMIT = 50_000;
const BATCH = 1000;

/** One page of history (newest first), read through the user's own client so RLS applies. */
function query(supabase: SupabaseClient, f: HistoryFilters, count = false) {
  const view = f.kind === "trips" ? "history_trips" : "history_allocations";
  let q = supabase.from(view).select("*", count ? { count: "exact" } : {}).gte("date", f.from).lte("date", f.to);
  if (f.base) q = q.eq("base_id", f.base);
  if (f.truck) q = q.ilike("truck", likeTerm(f.truck));
  if (f.driver) q = q.ilike("driver", likeTerm(f.driver));
  if (f.client) q = q.ilike("client", likeTerm(f.client));
  if (f.q) {
    const t = likeTerm(f.q);
    q = q.or(
      f.kind === "trips"
        ? `dn_or_gate_pass.ilike.${t},container_no.ilike.${t},remarks.ilike.${t}`
        : `remarks.ilike.${t},note.ilike.${t},vessel.ilike.${t}`,
    );
  }
  return q.order("date", { ascending: false }).order("truck").order("created_at").order("id");
}

export async function searchHistory(supabase: SupabaseClient, f: HistoryFilters) {
  const { data, count, error } = await query(supabase, f, true).range(0, PAGE_ROWS - 1);
  return { rows: (data ?? []) as Record<string, Cell>[], count: count ?? 0, error: error?.message ?? null };
}

/** Every matching row, 1000 at a time (PostgREST returns at most 1000 per request). */
export async function exportHistory(supabase: SupabaseClient, f: HistoryFilters) {
  const rows: Record<string, Cell>[] = [];
  for (let from = 0; from < EXPORT_LIMIT; from += BATCH) {
    const { data, error } = await query(supabase, f).range(from, from + BATCH - 1);
    if (error) return { rows, error: error.message };
    rows.push(...((data ?? []) as Record<string, Cell>[]));
    if (!data || data.length < BATCH) break;
  }
  return { rows, error: null };
}
