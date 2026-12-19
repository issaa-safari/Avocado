// Retrying Sales Order reads that failed (pure helpers, shared by ethos-sync and its tests).
// A read is tried 3 times in a run (once + 2 retries). An order that still fails is kept in
// public.ethos_retry and tried first on the next run, so it is never lost when "last modified" moves on.
//   404 (deleted in Ethos)    -> state not_found: not tried again
//   any other error           -> state retry; after 10 failed runs, once a day only

export const RETRY = {
  /** retries after the first try, in one run */
  retries: 2,
  /** wait before each retry (ms) */
  waitMs: [1000, 3000],
  /** after this many failed runs an order is tried once a day only */
  dailyAfterRuns: 10,
};

export type RetryRow = {
  name: string;
  state: "retry" | "not_found";
  failed_runs: number;
  first_failed_at: string;
  last_failed_at: string;
  next_try_at: string | null;
  last_error: string | null;
};

export type ReadResult<T> = { ok: true; doc: T } | { ok: false; notFound: boolean; error: string };

/** HTTP status from an Ethos error ("Ethos /api/... answered 404 Not Found"), if any. */
export function errorStatus(e: unknown): number | null {
  const s = (e as { status?: unknown })?.status;
  if (typeof s === "number") return s;
  const m = String(e instanceof Error ? e.message : e).match(/answered (\d{3})\b/);
  return m ? Number(m[1]) : null;
}

/** One read with up to RETRY.retries retries. A 404 is final at once (no point retrying). */
export async function readWithRetry<T>(
  read: () => Promise<T>,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<ReadResult<T>> {
  let last = "";
  for (let attempt = 0; attempt <= RETRY.retries; attempt++) {
    if (attempt > 0) await wait(RETRY.waitMs[attempt - 1] ?? 3000);
    try {
      return { ok: true, doc: await read() };
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
      if (errorStatus(e) === 404) return { ok: false, notFound: true, error: last };
    }
  }
  return { ok: false, notFound: false, error: last };
}

/** The ethos_retry row after a failed run. */
export function afterFailure(prev: RetryRow | null, name: string, r: { notFound: boolean; error: string }, now: Date): RetryRow {
  const at = now.toISOString();
  const runs = (prev?.failed_runs ?? 0) + 1;
  const daily = runs >= RETRY.dailyAfterRuns;
  return {
    name,
    state: r.notFound ? "not_found" : "retry",
    failed_runs: runs,
    first_failed_at: prev?.first_failed_at ?? at,
    last_failed_at: at,
    next_try_at: r.notFound ? null : daily ? new Date(now.getTime() + 86400_000).toISOString() : at,
    last_error: r.error.slice(0, 300),
  };
}

/** Saved failures to try this run (before the new names): state retry and due. */
export function dueNow(rows: RetryRow[], now: Date): string[] {
  return rows
    .filter((r) => r.state === "retry" && (!r.next_try_at || Date.parse(r.next_try_at) <= now.getTime()))
    .map((r) => r.name);
}

/**
 * The names to read this run, saved failures that are due first.
 * - listed: orders Ethos itself listed as changed (they exist): always read
 * - referenced: orders named by changed delivery notes: skipped while saved as not_found or waiting for their daily try
 */
export function namesToRead(listed: string[], referenced: string[], saved: RetryRow[], now: Date): string[] {
  const due = new Set(dueNow(saved, now));
  const held = new Set(saved.filter((r) => !due.has(r.name)).map((r) => r.name));
  return [...new Set([...due, ...listed, ...referenced.filter((n) => !held.has(n))])];
}
