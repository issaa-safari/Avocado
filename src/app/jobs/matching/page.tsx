import type { Metadata } from "next";
import Link from "next/link";
import { AppHeader } from "@/components/app-header";
import { requirePerm } from "@/lib/auth";
import { addDays, formatDate, todayISO } from "@/lib/dates";
import { countBy, LEVELS, UNIT_LEVELS, type RecordMatch, type UnitMatch } from "@/lib/ethos-matching";
import { ethosMatchingData } from "@/lib/ethos-matching-data";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Ethos matching (preview)" };

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 31;
const TONE: Record<string, string> = {
  sure: "bg-green-100 text-green-800",
  suggested: "bg-amber-100 text-amber-900",
  check: "bg-red-100 text-red-800",
};
const tone = (l: string) => TONE[l] ?? "bg-slate-100 text-slate-700";
const SHOW = ["notes", "trips", "truck-days"] as const;
type Show = (typeof SHOW)[number];
const SHORT: Record<string, string> = { suggested: "sugg.", "no allocation": "no line", "cancelled, unmatched": "canc.", "no match": "none", "left out": "out" };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function Badge({ level }: { level: string }) {
  return <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${tone(level)}`}>{level}</span>;
}

function Summary({ title, rows, levels }: { title: string; rows: { base: string; shunting: boolean; level: string; oldLevel: string }[]; levels: readonly string[] }) {
  const groups = countBy(rows, levels);
  const total = (l: string, w: "now" | "old") => groups.reduce((n, g) => n + (g[w][l] ?? 0), 0);
  return (
    <section className="card mt-4" aria-label={title}>
      <h2 className="text-base font-bold">{title}</h2>
      <p className="text-xs text-slate-500">
        New rule; the old rule in grey.{" "}
        {levels.filter((l) => SHORT[l]).map((l) => `${SHORT[l]} = ${l}`).join(" · ")}
      </p>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr>
              <th className="px-1 py-1 text-left text-xs font-semibold text-slate-500">Base</th>
              {levels.map((l) => (
                <th key={l} className="px-1 py-1 text-right text-xs font-semibold text-slate-500" title={l}>{SHORT[l] ?? l}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <tr key={g.base + g.kind} className="border-t border-slate-100">
                <td className="px-1 py-1">
                  {cap(g.base)} <span className="block text-xs text-slate-500">{g.kind}</span>
                </td>
                {levels.map((l) => (
                  <td key={l} className="px-1 py-1 text-right tabular-nums">
                    {g.now[l] || "–"} <span className="block text-xs text-slate-400">{g.old[l] || "–"}</span>
                  </td>
                ))}
              </tr>
            ))}
            <tr className="border-t-2 border-slate-200 font-semibold" data-testid={`total-${title}`}>
              <td className="px-1 py-1">All</td>
              {levels.map((l) => (
                <td key={l} className="px-1 py-1 text-right tabular-nums">
                  {total(l, "now")} <span className="block text-xs font-normal text-slate-400">{total(l, "old")}</span>
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}

function RecordCard({ r }: { r: RecordMatch }) {
  return (
    <li className="border-t border-slate-100 py-2 first:border-t-0" data-testid="match-record">
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 font-semibold">
          {r.plate} · {formatDate(r.date)}
          <span className="block break-all font-mono text-xs font-normal text-slate-500">{r.name}</span>
        </p>
        <Badge level={r.level} />
      </div>
      <p className="mt-1 text-sm">{r.reason}</p>
      <p className="text-xs text-slate-500">
        Ethos: {r.jobFile || "no job file"} · {r.ethosClient || "no client"} · {r.ethosStatus}
      </p>
      {r.line && (
        <p className="text-xs text-slate-500">
          Line {formatDate(r.line.date)} ({r.line.shifts}): {r.line.jobFile || "no job file"} · {r.line.client || "no client"} · {r.line.route}
        </p>
      )}
      <p className="text-xs text-slate-500">
        {cap(r.base)} · {r.jobType}
        {r.gps && <> · GPS: {r.gps}</>} · old rule: {r.oldLevel}
      </p>
    </li>
  );
}

function UnitCard({ u }: { u: UnitMatch }) {
  return (
    <li className="border-t border-slate-100 py-2 first:border-t-0" data-testid="match-unit">
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 font-semibold">
          {u.plate} · {formatDate(u.date)}
          <span className="block text-xs font-normal text-slate-500">{cap(u.base)} · {u.jobType} · {u.shifts}</span>
        </p>
        <Badge level={u.level} />
      </div>
      <p className="text-xs text-slate-500">
        {u.jobFile || "no job file"} · {u.client || "no client"} · {u.route}
      </p>
      <p className="text-xs text-slate-500">
        {u.notes.length ? `Notes: ${u.notes.join(", ")}` : "No note linked"} · old rule: {u.oldLevel}
      </p>
    </li>
  );
}

export default async function MatchingPage({ searchParams }: PageProps<"/jobs/matching">) {
  const profile = await requirePerm("job_control");
  const sp = await searchParams;
  const pick = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const today = todayISO();
  let to = ISO.test(pick("to")) ? pick("to") : today;
  if (to > today) to = today;
  let from = ISO.test(pick("from")) ? pick("from") : addDays(to, -9);
  if (from > to) from = to;
  if (from < addDays(to, -(MAX_DAYS - 1))) from = addDays(to, -(MAX_DAYS - 1));
  const show: Show = (SHOW as readonly string[]).includes(pick("show")) ? (pick("show") as Show) : "notes";
  const levels: readonly string[] = show === "truck-days" ? UNIT_LEVELS : LEVELS;
  const level = levels.includes(pick("level")) ? pick("level") : show === "truck-days" ? "no match" : "check";

  const supabase = await createClient();
  const m = await ethosMatchingData(supabase, from, to);
  const list = show === "truck-days" ? m.units.filter((u) => u.level === level) : (show === "trips" ? m.trips : m.notes).filter((r) => r.level === level);
  const href = (q: Record<string, string>) => `/jobs/matching?${new URLSearchParams({ from, to, show, level, ...q })}`;

  return (
    <>
      <AppHeader profile={profile} />
      <main className="mx-auto w-full max-w-4xl flex-1 px-4 pt-4 pb-24">
        <Link href="/jobs" className="text-sm text-brand-700 underline">← Job control</Link>
        <h1 className="mt-1 text-xl font-bold">Ethos matching (preview)</h1>
        <p className="mt-1 rounded-lg bg-slate-100 px-3 py-2 text-sm" data-testid="preview-note">
          Preview only: nothing is linked or saved. GPS is shown as support and never makes a match.
        </p>

        <form className="card mt-4 flex flex-wrap items-end gap-3" method="get">
          <label className="text-sm">
            <span className="label">From</span>
            <input className="input" type="date" name="from" defaultValue={from} max={today} />
          </label>
          <label className="text-sm">
            <span className="label">To</span>
            <input className="input" type="date" name="to" defaultValue={to} max={today} />
          </label>
          <input type="hidden" name="show" value={show} />
          <button className="btn btn-primary" type="submit">Show</button>
          <p className="w-full text-xs text-slate-500">
            {formatDate(from)} to {formatDate(to)} · up to {MAX_DAYS} days · Standby and Yard / Workshop are left out
          </p>
        </form>

        <Summary title="Truck-days" rows={m.units} levels={UNIT_LEVELS} />
        <Summary title="Delivery notes" rows={m.notes} levels={LEVELS} />
        <Summary title="Delivery trips" rows={m.trips} levels={LEVELS} />

        <section className="card mt-4" aria-label="List">
          <div className="flex flex-wrap gap-2" role="tablist">
            {SHOW.map((s) => (
              <Link key={s} href={href({ show: s, level: s === "truck-days" ? "no match" : "check" })} role="tab" aria-selected={s === show}
                className={`rounded-full px-3 py-1 text-sm ${s === show ? "bg-brand-700 text-white" : "bg-slate-100"}`}>
                {cap(s)}
              </Link>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            {levels.map((l) => (
              <Link key={l} href={href({ level: l })} aria-current={l === level ? "true" : undefined}
                className={`rounded-full border px-2 py-0.5 text-xs ${l === level ? "border-brand-700 font-semibold" : "border-slate-200"}`}>
                {l}
              </Link>
            ))}
          </div>
          <p className="mt-2 text-sm text-slate-600" data-testid="list-count">{list.length} {show} · {level}</p>
          <ul className="mt-1">
            {show === "truck-days"
              ? (list as UnitMatch[]).map((u, i) => <UnitCard key={i} u={u} />)
              : (list as RecordMatch[]).map((r) => <RecordCard key={r.name} r={r} />)}
          </ul>
        </section>
      </main>
    </>
  );
}
