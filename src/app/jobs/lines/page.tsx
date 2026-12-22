import type { Metadata } from "next";
import Link from "next/link";
import { AppHeader } from "@/components/app-header";
import { requirePerm } from "@/lib/auth";
import { addDays, formatDate, todayISO } from "@/lib/dates";
import { jobTotals, jobWindow, MAX_JOB_DAYS } from "@/lib/job-lines";
import { createClient } from "@/lib/supabase/server";
import { JobList, type JobLine } from "./job-list";

export const metadata: Metadata = { title: "Jobs" };

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const TABS = [
  ["to_match", "To match"],
  ["ready", "Ready to bill"],
  ["open", "Open"],
  ["invoiced", "Invoiced"],
  ["all", "All"],
] as const;
type Tab = (typeof TABS)[number][0];

/** Stage 4: one line per job (Job File > allocation > trip > delivery note > invoice). Job control only. */
export default async function JobLinesPage({ searchParams }: PageProps<"/jobs/lines">) {
  const profile = await requirePerm("job_control");
  const sp = await searchParams;
  const pick = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const today = todayISO();
  const w = jobWindow();
  let to = ISO.test(pick("to")) ? pick("to") : w.to;
  if (to > today) to = today;
  let from = ISO.test(pick("from")) ? pick("from") : w.from;
  if (from > to) from = to;
  if (from < addDays(to, -(MAX_JOB_DAYS - 1))) from = addDays(to, -(MAX_JOB_DAYS - 1));
  const tab: Tab = TABS.some(([k]) => k === pick("tab")) ? (pick("tab") as Tab) : "to_match";
  const q = pick("q").trim().toLowerCase();

  const supabase = await createClient();
  const [lines, totals] = await Promise.all([
    supabase.rpc("job_lines", { p_from: from, p_to: to }),
    jobTotals(supabase, from, to),
  ]);
  const rows = (lines.data ?? []) as JobLine[];
  const count = (k: Tab) => (k === "all" ? rows.length : rows.filter((r) => r.state === k).length);
  const shown = rows
    .filter((r) => tab === "all" || r.state === tab)
    .filter((r) => !q || [r.job_file, r.client, r.payer].some((x) => x?.toLowerCase().includes(q)));
  const href = (o: Record<string, string>) => `/jobs/lines?${new URLSearchParams({ from, to, tab, ...(q ? { q } : {}), ...o })}`;
  const isDefault = from === w.from && to === w.to;

  return (
    <>
      <AppHeader profile={profile} />
      <main className="mx-auto w-full max-w-4xl flex-1 px-3 pt-4 pb-24 sm:px-4">
        <p className="text-sm">
          <Link href="/jobs" className="text-brand-700 underline">← Job control</Link>
        </p>
        <h1 className="mt-1 text-xl font-bold">Jobs</h1>
        <p className="mt-1 text-xs text-slate-500">
          One line per Job File: allocation → trips → delivery notes → invoices. <b>To match</b>: a note to check, a note with no
          allocation line, or a truck that moved with no note. <b>Ready to bill</b>: every unbilled note is SURE and ready.
          Tap a line for its details.
        </p>

        <form className="mt-3 flex flex-wrap items-end gap-2" method="get">
          <label className="text-sm">
            <span className="label">From</span>
            <input className="input" type="date" name="from" defaultValue={from} max={today} />
          </label>
          <label className="text-sm">
            <span className="label">To</span>
            <input className="input" type="date" name="to" defaultValue={to} max={today} />
          </label>
          <label className="text-sm">
            <span className="label">Find</span>
            <input className="input" type="search" name="q" defaultValue={q} placeholder="Job File or client" />
          </label>
          <input type="hidden" name="tab" value={tab} />
          <button className="btn btn-primary" type="submit">Show</button>
        </form>
        <p className="mt-1 text-xs text-slate-500">
          {formatDate(from)} to {formatDate(to)}{isDefault ? " · the same 14 days as Home" : ""} · up to {MAX_JOB_DAYS} days
        </p>

        {(lines.error || !totals) && (
          <p role="alert" className="mt-3 rounded bg-red-50 px-2 py-1 text-sm text-red-700">{lines.error?.message ?? "Could not load the totals."}</p>
        )}

        {totals && (
          <section className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Totals" data-testid="job-totals">
            {([
              ["to_match", "To match", totals.to_match, "text-amber-800"],
              ["ready", "Ready to bill", totals.ready, "text-green-800"],
              ["open", "Open", totals.open, "text-sky-800"],
              ["invoiced", "Invoiced", totals.invoiced, "text-slate-700"],
            ] as const).map(([k, label, n, tone]) => (
              <Link key={k} href={href({ tab: k })} className="rounded-xl border border-slate-200 bg-white p-2 shadow-sm" data-total={k}>
                <span className="block text-xs text-slate-500">{label}</span>
                <span className={`text-2xl font-bold ${tone}`}>{n}</span>
              </Link>
            ))}
          </section>
        )}
        {totals && (
          <p className="mt-1 text-xs text-slate-500">
            {totals.jobs} jobs · {totals.notes_ready} notes ready to bill · {totals.notes_to_check} notes to check ·{" "}
            {totals.moved_no_note} truck-days moved with no note
          </p>
        )}

        <nav className="mt-3 flex flex-wrap gap-2 text-sm" aria-label="Show">
          {TABS.map(([k, label]) => (
            <Link key={k} href={href({ tab: k })} aria-current={k === tab ? "page" : undefined}
              className={`rounded-full px-3 py-1 font-semibold ${k === tab ? "bg-brand-700 text-white" : "bg-slate-100 text-slate-700"}`}>
              {label} {count(k)}
            </Link>
          ))}
        </nav>
        {q && <p className="mt-2 text-sm text-slate-600">{shown.length} found for “{q}”</p>}
        <JobList rows={shown} from={from} to={to} />
      </main>
    </>
  );
}
