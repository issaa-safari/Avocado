import { describe, expect, it } from "vitest";
import { afterFailure, errorStatus, namesToRead, readWithRetry, RETRY, type RetryRow } from "../../supabase/functions/_shared/ethos-retry";

const noWait = async () => {};
const now = new Date("2026-12-18T07:00:00Z");
const row = (o: Partial<RetryRow>): RetryRow => ({
  name: "SAL-ORD-2026-00001",
  state: "retry",
  failed_runs: 1,
  first_failed_at: "2026-12-17T07:00:00Z",
  last_failed_at: "2026-12-17T07:00:00Z",
  next_try_at: "2026-12-17T07:00:00Z",
  last_error: "x",
  ...o,
});
const httpError = (status: number) => Object.assign(new Error(`Ethos /api/resource/Sales%20Order/X answered ${status} Err`), { status });

describe("reading a Sales Order with retries", () => {
  it("retries twice, then reports the failure", async () => {
    let calls = 0;
    const r = await readWithRetry(async () => {
      calls++;
      throw httpError(502);
    }, noWait);
    expect(calls).toBe(1 + RETRY.retries);
    expect(r).toEqual({ ok: false, notFound: false, error: expect.stringContaining("502") });
  });

  it("succeeds on a retry", async () => {
    let calls = 0;
    const r = await readWithRetry(async () => {
      if (++calls < 3) throw new Error("timeout");
      return { data: { name: "A" } };
    }, noWait);
    expect(r).toEqual({ ok: true, doc: { data: { name: "A" } } });
  });

  it("does not retry a 404 (deleted in Ethos)", async () => {
    let calls = 0;
    const r = await readWithRetry(async () => {
      calls++;
      throw httpError(404);
    }, noWait);
    expect(calls).toBe(1);
    expect(r).toMatchObject({ ok: false, notFound: true });
  });

  it("reads the status from the error, or from its message", () => {
    expect(errorStatus(httpError(404))).toBe(404);
    expect(errorStatus(new Error("Ethos /api/x answered 503 Service Unavailable"))).toBe(503);
    expect(errorStatus(new Error("network down"))).toBeNull();
  });
});

describe("what is kept after a failed run", () => {
  it("a new failure is tried again on the next run", () => {
    const r = afterFailure(null, "A", { notFound: false, error: "502" }, now);
    expect(r).toMatchObject({ name: "A", state: "retry", failed_runs: 1, next_try_at: now.toISOString() });
  });

  it("a 404 is marked not found and has no next try", () => {
    const r = afterFailure(row({ name: "A", failed_runs: 3 }), "A", { notFound: true, error: "404" }, now);
    expect(r).toMatchObject({ state: "not_found", failed_runs: 4, next_try_at: null, first_failed_at: "2026-12-17T07:00:00Z" });
  });

  it("after 10 failed runs it waits a day", () => {
    expect(afterFailure(row({ failed_runs: 8 }), "A", { notFound: false, error: "e" }, now).next_try_at).toBe(now.toISOString());
    expect(afterFailure(row({ failed_runs: 9 }), "A", { notFound: false, error: "e" }, now).next_try_at).toBe("2026-12-19T07:00:00.000Z");
  });

  it("keeps the error short", () => {
    expect(afterFailure(null, "A", { notFound: false, error: "e".repeat(1000) }, now).last_error).toHaveLength(300);
  });
});

describe("which orders are read this run", () => {
  const saved = [
    row({ name: "DUE" }),
    row({ name: "WAITING", failed_runs: 12, next_try_at: "2026-12-18T20:00:00Z" }),
    row({ name: "GONE", state: "not_found", next_try_at: null }),
  ];

  it("saved failures that are due come first; no duplicates", () => {
    expect(namesToRead(["NEW", "DUE"], [], saved, now)).toEqual(["DUE", "NEW"]);
  });

  it("a deleted order named only by a delivery note is not read again", () => {
    expect(namesToRead([], ["GONE", "WAITING", "OTHER"], saved, now)).toEqual(["DUE", "OTHER"]);
  });

  it("an order Ethos lists as changed is always read", () => {
    expect(namesToRead(["GONE", "WAITING"], [], saved, now)).toEqual(["DUE", "GONE", "WAITING"]);
  });
});
