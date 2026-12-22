import Link from "next/link";
import { formatDate } from "@/lib/dates";
import type { JobTotals } from "@/lib/job-lines";

/** Stage 4: the same totals on Home and Job control (one database function, same 14 days). */
export function JobTotalsCard({ totals, compact = false }: { totals: JobTotals | null; compact?: boolean }) {
  if (!totals) return <p className="mt-3 rounded bg-red-50 px-2 py-1 text-sm text-red-700">Job totals could not be loaded.</p>;
  const q = new URLSearchParams({ from: totals.from, to: totals.to });
  const cells = [
    ["to_match", "To match", totals.to_match, "text-amber-800"],
    ["ready", "Ready to bill", totals.ready, "text-green-800"],
    ...(compact ? [] : ([["open", "Open", totals.open, "text-sky-800"], ["invoiced", "Invoiced", totals.invoiced, "text-slate-700"]] as const)),
  ] as const;
  return (
    <section className={`card ${compact ? "mt-3" : "mt-4"}`} aria-label="Jobs" data-testid="job-totals-card">
      <h2 className="flex items-baseline justify-between gap-2 text-base font-bold">
        <Link href={`/jobs/lines?${q}`} className="text-brand-700">Jobs →</Link>
        <span className="text-xs font-normal text-slate-500">{formatDate(totals.from)} – {formatDate(totals.to)} · {totals.jobs} jobs</span>
      </h2>
      <div className={`mt-2 grid gap-2 ${compact ? "grid-cols-2" : "grid-cols-2 sm:grid-cols-4"}`}>
        {cells.map(([k, label, n, tone]) => (
          <Link key={k} href={`/jobs/lines?${q}&tab=${k}`} className="rounded-lg border border-slate-200 p-2" data-total={k}>
            <span className="block text-xs text-slate-500">{label}</span>
            <span className={`text-2xl font-bold ${tone}`}>{n}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}
