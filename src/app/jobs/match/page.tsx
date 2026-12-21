import type { Metadata } from "next";
import Link from "next/link";
import { AppHeader } from "@/components/app-header";
import { requirePerm } from "@/lib/auth";
import { addDays, formatDate, todayISO } from "@/lib/dates";
import { createClient } from "@/lib/supabase/server";
import { DayList, LinkList, RunNow, type DayRow, type LinkRow } from "./match-list";

export const metadata: Metadata = { title: "Match Ethos to trucks" };

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 62;
const TABS = [
  ["check", "To check"],
  ["suggested", "Suggested"],
  ["moved", "Moved, no note"],
  ["ready", "Ready to bill"],
  ["sure", "Sure"],
  ["trips", "Trips to check"],
  ["rejected", "Not this truck"],
  ["days", "All truck-days"],
] as const;
type Tab = (typeof TABS)[number][0];
const WHY_ORDER = ["moved_no_note", "no_gps", "may_come", "not_moved", "covered", "left_out"] as const;
const WHY_LABEL: Record<string, string> = {
  matched: "Matched", moved_no_note: "Moved, no note", no_gps: "No GPS, no note", may_come: "Note may still come",
  not_moved: "Didn't move", covered: "Covered by earlier note", left_out: "Standby / Yard",
};

const needsCheck = (r: LinkRow) =>
  r.state !== "rejected" && (r.level === "check" || (r.level === "sure" && r.gps === "disagrees" && r.state === "auto"));

/** Stage 3: Ethos delivery notes and trips matched to truck-days in the database. Job control only. */
export default async function MatchPage({ searchParams }: PageProps<"/jobs/match">) {
  const profile = await requirePerm("job_control");
  const sp = await searchParams;
  const pick = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const today = todayISO();
  let to = ISO.test(pick("to")) ? pick("to") : today;
  if (to > today) to = today;
  let from = ISO.test(pick("from")) ? pick("from") : addDays(to, -13);
  if (from > to) from = to;
  if (from < addDays(to, -(MAX_DAYS - 1))) from = addDays(to, -(MAX_DAYS - 1));
  const tab: Tab = TABS.some(([k]) => k === pick("tab")) ? (pick("tab") as Tab) : "check";
  const why = pick("why");

  const supabase = await createClient();
  const [links, days] = await Promise.all([
    supabase.rpc("ethos_link_list", { p_from: from, p_to: to }),
    supabase.rpc("truck_day_match_list", { p_from: from, p_to: to }),
  ]);
  const all = (links.data ?? []) as LinkRow[];
  const notes = all.filter((r) => r.kind === "note");
  const trips = all.filter((r) => r.kind === "trip");
  const units = (days.data ?? []) as DayRow[];

  const lists: Record<Exclude<Tab, "moved" | "days">, LinkRow[]> = {
    check: notes.filter(needsCheck),
    suggested: notes.filter((r) => r.level === "suggested" && r.state === "auto"),
    ready: notes.filter((r) => r.ready),
    sure: notes.filter((r) => r.level === "sure" && r.state !== "rejected"),
    trips: trips.filter(needsCheck),
    rejected: notes.filter((r) => r.state === "rejected"),
  };
  const moved = units.filter((u) => u.why === "moved_no_note");
  const count = (k: Tab) => (k === "moved" ? moved.length : k === "days" ? units.length : lists[k].length);
  const byWhy = (w: string) => units.filter((u) => (w === "matched" ? u.level !== null : u.why === w));
  const href = (q: Record<string, string>) => `/jobs/match?${new URLSearchParams({ from, to, tab, ...q })}`;
  const noLine = notes.filter((r) => r.level === "no_allocation").length;

  return (
    <>
      <AppHeader profile={profile} />
      <main className="mx-auto w-full max-w-4xl flex-1 px-3 pt-4 pb-24 sm:px-4">
        <p className="text-sm">
          <Link href="/jobs" className="text-brand-700 underline">← Job control</Link>
        </p>
        <h1 className="mt-1 text-xl font-bold">Match Ethos to trucks</h1>
        <p className="mt-1 text-xs text-slate-500">
          Each delivery note is matched to a truck-day: <b>SURE</b> by slip or Job File, <b>SUGGESTED</b> when only the owner, route
          or description agrees, <b>CHECK</b> otherwise. GPS supports a match but never makes one. A Job File is added to the
          allocation only when you confirm. Checked after each Ethos copy and every night.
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
          <input type="hidden" name="tab" value={tab} />
          <button className="btn btn-primary" type="submit">Show</button>
        </form>
        <p className="mt-1 text-xs text-slate-500">{formatDate(from)} to {formatDate(to)} · up to {MAX_DAYS} days</p>
        <div className="mt-2"><RunNow from={from} to={to} /></div>

        {(links.error || days.error) && (
          <p role="alert" className="mt-3 rounded bg-red-50 px-2 py-1 text-sm text-red-700">{links.error?.message ?? days.error?.message}</p>
        )}

        <section className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Totals" data-testid="match-totals">
          {([
            ["check", "To check", "text-amber-800"],
            ["suggested", "Suggested", "text-sky-800"],
            ["moved", "Moved, no note", "text-red-800"],
            ["ready", "Ready to bill", "text-green-800"],
          ] as const).map(([k, label, tone]) => (
            <Link key={k} href={href({ tab: k })} className="rounded-xl border border-slate-200 bg-white p-2 shadow-sm">
              <span className="block text-xs text-slate-500">{label}</span>
              <span className={`text-2xl font-bold ${tone}`}>{count(k)}</span>
            </Link>
          ))}
        </section>
        <p className="mt-1 text-xs text-slate-500">
          {notes.length} delivery notes · {lists.sure.length} sure · {noLine} with no allocation line · {trips.length} trips
        </p>

        <nav className="mt-3 flex flex-wrap gap-2 text-sm" aria-label="Show">
          {TABS.map(([k, label]) => (
            <Link key={k} href={href({ tab: k })} aria-current={k === tab ? "page" : undefined}
              className={`rounded-full px-3 py-1 font-semibold ${k === tab ? "bg-brand-700 text-white" : "bg-slate-100 text-slate-700"}`}>
              {label} {count(k)}
            </Link>
          ))}
        </nav>

        {tab === "moved" && (
          <>
            <p className="mt-2 text-xs text-slate-500">GPS shows the truck moved, it was allocated, and no delivery note came within 7 days.</p>
            <DayList rows={moved} />
          </>
        )}
        {tab === "days" && (
          <>
            <div className="mt-2 flex flex-wrap gap-1 text-xs">
              {(["matched", ...WHY_ORDER] as const).map((w) => (
                <Link key={w} href={href({ why: w })} aria-current={w === why ? "true" : undefined}
                  className={`rounded-full border px-2 py-0.5 ${w === why ? "border-brand-700 font-semibold" : "border-slate-200"}`}>
                  {WHY_LABEL[w]} {byWhy(w).length}
                </Link>
              ))}
            </div>
            <DayList rows={why ? byWhy(why) : units} />
          </>
        )}
        {tab !== "moved" && tab !== "days" && <LinkList rows={lists[tab]} />}
      </main>
    </>
  );
}
