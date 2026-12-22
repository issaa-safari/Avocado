import type { Metadata } from "next";
import Link from "next/link";
import { after } from "next/server";
import type { ReactNode } from "react";
import { AppHeader } from "@/components/app-header";
import { requirePerm } from "@/lib/auth";
import { addDays, formatDate, todayISO } from "@/lib/dates";
import { hoursText, shortTime, siteName } from "@/lib/gps";
import { jobControlData } from "@/lib/job-control-data";
import { jobTotals } from "@/lib/job-lines";
import { saveCount } from "@/lib/job-control-count";
import { JobTotalsCard } from "@/components/job-totals-card";
import { JOB_CONTROL } from "@/lib/job-control-settings";
import { COUNTED_SECTIONS, type ActiveFile, type UnbilledGroup } from "@/lib/job-control";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Job control" };

function Section({ title, help, count, tone = "amber", children, id }: { title: string; help: string; count: number; tone?: "amber" | "red" | "info"; children: ReactNode; id?: string }) {
  const badge = !count
    ? "bg-green-100 text-green-800"
    : tone === "red"
      ? "bg-red-100 text-red-800"
      : tone === "info"
        ? "bg-slate-100 text-slate-700"
        : "bg-amber-100 text-amber-900";
  return (
    <section className="card mt-4" aria-label={title} id={id}>
      <h2 className="flex items-center justify-between gap-2 text-base font-bold">
        {title}
        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${badge}`}>{count || "✓ none"}</span>
      </h2>
      <p className="text-xs text-slate-500">{help}</p>
      {count > 0 && <div className="mt-2 overflow-x-auto">{children}</div>}
    </section>
  );
}

const th = "px-2 py-1 text-left text-xs font-semibold text-slate-500";
const td = "px-2 py-1 align-top";
const START: Record<string, string> = { site: "reached", stop: "30-min stop", km: "50 km", allocation: "new allocation" };
const qtyText = (f: ActiveFile) =>
  f.qty ? `${fmt(f.qty.delivered)} of ${fmt(f.qty.qty)} ${f.qty.uom} · ${fmt(f.qty.remaining)} left` : f.items.length ? "units differ" : "no quantities";
const fmt = (n: number) => (Math.round(n * 100) / 100).toLocaleString("en-GB");
const File = ({ name }: { name: string | null }) =>
  name ? <span className="whitespace-nowrap font-mono text-xs">{name}</span> : <span className="text-xs text-amber-800">No job file yet</span>;

function UnbilledTable({ rows }: { rows: UnbilledGroup[] }) {
  return (
    <table className="w-full text-sm">
      <thead>
        <tr>
          <th className={th}>Job File</th>
          <th className={th}>Customer</th>
          <th className={`${th} text-right`}>Notes</th>
          <th className={th}>Dated</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((g) => (
          <tr key={g.so_name ?? "none"} className="border-t border-slate-100">
            <td className={td}>
              <File name={g.so_name} />
              <span className="block text-xs text-slate-500">{g.examples.join(", ")}{g.notes > g.examples.length ? " …" : ""}</span>
            </td>
            <td className={td}>{g.customer ?? ""}</td>
            <td className={`${td} text-right font-semibold`}>{g.notes}</td>
            <td className={`${td} whitespace-nowrap`}>{g.oldest === g.newest ? formatDate(g.oldest) : `${formatDate(g.oldest)}–${formatDate(g.newest)}`}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function FilesTable({ rows, today }: { rows: ActiveFile[]; today?: boolean }) {
  return (
    <table className="w-full text-sm">
      <thead>
        <tr>
          <th className={th}>Job File</th>
          <th className={th}>Customer · consignee</th>
          {today && <th className={th}>Trucks today</th>}
          <th className={th}>Delivered</th>
          <th className={th}>Last truck</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((f) => (
          <tr key={f.name} className="border-t border-slate-100">
            <td className={td}>
              <File name={f.name} />
              <span className="block text-xs text-slate-500">
                {f.status} · opened {formatDate(f.created_at?.slice(0, 10))}
                {f.bl_number ? ` · BL ${f.bl_number}` : ""}
              </span>
            </td>
            <td className={td}>
              {f.customer_name}
              {f.consignee && <span className="block text-xs text-slate-500">{f.consignee}{f.job_location ? ` · ${f.job_location}` : ""}</span>}
            </td>
            {today && <td className={td}>{f.trucks.length ? f.trucks.join(", ") : <span className="text-slate-400">none</span>}</td>}
            <td className={td}>{qtyText(f)}</td>
            <td className={`${td} whitespace-nowrap`}>{f.last_truck_at ? shortTime(f.last_truck_at) : "never"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

type AllocationFlag = {
  date: string;
  base_id: string;
  slot: string;
  job_id: string;
  line_id: string;
  plate: string;
  client_name: string | null;
  flag: string;
  detail: string;
  instruction_by: string | null;
  from_place: string | null;
  to_place: string | null;
  job_file: string | null;
};

/** Job control: every truck job has a Job File, every active Job File has trucks. Only for job_control. */
export default async function JobsPage() {
  const profile = await requirePerm("job_control");
  const supabase = await createClient();
  const [d, totals] = await Promise.all([jobControlData(supabase), jobTotals(supabase)]);
  // the Home badge shows this same count (saved after the page is sent)
  after(() => saveCount(supabase, d));
  const s = JOB_CONTROL;
  const red = d.noJobFile.filter((x) => x.level === "red").length;
  // Stage 2: what the allocation flagged the same day (no Job File yet, not sure, client not known, owner not mapped)
  const today = todayISO();
  const { data: flagRows } = await supabase.rpc("allocation_flags", { p_from: addDays(today, -6), p_to: addDays(today, 1) });
  const flags = (flagRows ?? []) as AllocationFlag[];

  return (
    <>
      <AppHeader profile={profile} />
      <main className="mx-auto w-full max-w-4xl flex-1 px-4 pt-4 pb-24">
        <div className="flex items-center justify-between gap-2">
          <h1 className="text-xl font-bold">Job control</h1>
          <span className="flex flex-wrap justify-end gap-x-3 text-sm">
            <Link href="/jobs/lines" className="text-brand-700 underline" data-testid="lines-link">Jobs</Link>
            <Link href="/jobs/owners" className="text-brand-700 underline" data-testid="owners-link">Cargo owners</Link>
            <Link href="/jobs/match" className="text-brand-700 underline" data-testid="match-link">Match Ethos</Link>
            <Link href="/jobs/matching" className="text-brand-700 underline" data-testid="matching-link">Ethos matching (preview)</Link>
          </span>
        </div>
        <p className="mt-1 text-xs text-slate-500">
          {d.synced
            ? d.synced.ok
              ? `Ethos copied ${shortTime(d.synced.at)} (read only).`
              : `⚠ The last Ethos copy failed (${shortTime(d.synced.at)}): ${d.synced.error ?? "unknown error"}.`
            : "Nothing copied from Ethos yet."}{" "}
          {d.ethosFailing.retry > 0 && (
            <span className="font-semibold text-amber-800">
              ⚠ {d.ethosFailing.retry} sales order{d.ethosFailing.retry === 1 ? "" : "s"} still failing to copy (retried every run).{" "}
            </span>
          )}
          {d.ethosFailing.notFound > 0 && `${d.ethosFailing.notFound} deleted in Ethos (not retried). `}
          A job starts when a truck leaves the yard and reaches a customer, loading site or border, stops {s.stopMinutes} min outside known
          sites, or drives {s.startKm} km. Jobs from the last {s.showDays} days.
        </p>
        <JobTotalsCard totals={totals} />

        <p className="mt-3 text-sm font-semibold" data-testid="to-check">
          {d.count ? `${d.count} to check` : "Nothing to check ✓"}
        </p>
        <nav className="mt-2 flex flex-wrap gap-2 text-sm" aria-label="Summary">
          {COUNTED_SECTIONS.map(({ key, label, href }) => {
            const n = d[key].length;
            return (
              <a key={key} href={href} className={`rounded-full px-3 py-1 font-semibold ${n ? "bg-amber-100 text-amber-900" : "bg-green-100 text-green-800"}`}>
                {label} {n || "✓"}
              </a>
            );
          })}
        </nav>

        <Section
          id="from-allocation"
          title="From the allocation"
          help="Trucks that left without a confirmed Job File: no Job File yet (Finance to confirm the payer), not sure which file, client not known, or a file whose owner isn't linked to a client. Last 7 days; cancelled jobs are left out."
          count={flags.length}
        >
          <table className="w-full text-sm">
            <tbody>
              {flags.map((f) => (
                <tr key={f.line_id} className="border-t border-slate-100">
                  <td className={`${td} font-semibold`}>{f.plate}</td>
                  <td className={td}>
                    <span className="font-medium text-amber-900">{f.detail}</span>
                    <span className="block text-xs text-slate-600">
                      {f.client_name ?? "No client"}
                      {f.from_place || f.to_place ? ` · ${f.from_place ?? "?"} → ${f.to_place ?? "?"}` : ""}
                      {f.instruction_by ? ` · instruction from ${f.instruction_by}` : ""}
                    </span>
                    {f.job_file && <File name={f.job_file} />}
                  </td>
                  <td className={`${td} whitespace-nowrap text-xs text-slate-500`}>
                    {formatDate(f.date)}
                    {f.slot !== "day" ? ` · ${f.slot}` : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        <Section id="unauthorised" title="Unauthorised" tone="red" help="A job started with no allocation for the truck that day. A truck still out on an earlier allocation is not counted." count={d.unauthorised.length}>
          <table className="w-full text-sm">
            <tbody>
              {d.unauthorised.map((j) => (
                <tr key={`${j.truck_id}-${j.started_at}`} className="border-t border-slate-100">
                  <td className={`${td} font-semibold`}>{j.plate}</td>
                  <td className={td}>
                    left {j.origin ? siteName(j.origin) : "the yard"} {shortTime(j.departed_at)} · started {shortTime(j.started_at)} ({START[j.start_reason]}
                    {j.start_place ? ` ${siteName(j.start_place)}` : ""})
                    {j.customer && <span className="block text-xs text-slate-500">customer {siteName(j.customer)} {shortTime(j.customer_at!)}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        <Section
          id="no-file"
          title="No Job File"
          tone={red ? "red" : "amber"}
          help={`Allocated truck started a job with no Job File. Amber at start, red at ${s.noFileRedHour}:00 (or ${String(s.noFileRedNextDayHour).padStart(2, "0")}:00 the next day for jobs started after ${s.noFileRedHour}:00). A delivery note for the truck that day or the day before counts as its file.`}
          count={d.noJobFile.length}
        >
          <table className="w-full text-sm">
            <tbody>
              {d.noJobFile.map((j) => (
                <tr key={j.lines[0].id} className="border-t border-slate-100">
                  <td className={td}>
                    <span className={`rounded px-1.5 py-0.5 text-xs font-bold ${j.level === "red" ? "bg-red-600 text-white" : "bg-amber-300 text-amber-950"}`}>
                      {j.level === "red" ? "RED" : "AMBER"}
                    </span>
                  </td>
                  <td className={`${td} font-semibold`}>{j.plate}</td>
                  <td className={td}>
                    {j.lines[0].client ?? "—"}
                    {j.lines[0].to_place ? ` → ${j.lines[0].to_place}` : ""}
                    <span className="block text-xs text-slate-500">
                      allocation {formatDate(j.lines[0].date)} · started {shortTime(j.started_at)}
                      {j.level === "amber" ? ` · red at ${shortTime(j.red_at)}` : ""}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        <Section id="wrong-file" title="Wrong Job File" help="The truck's delivery note that day is on a different Job File from its allocation." count={d.wrongJobFile.length}>
          <table className="w-full text-sm">
            <tbody>
              {d.wrongJobFile.map((w) => (
                <tr key={w.line.id} className="border-t border-slate-100">
                  <td className={`${td} font-semibold`}>{w.plate}</td>
                  <td className={td}>
                    {formatDate(w.line.date)} · allocation <File name={w.line.job_file} />
                    <span className="block text-xs text-slate-500">
                      Ethos: {w.notes.map((n) => `${n.name} on ${n.so_name}`).join(", ")}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        <Section id="no-note" title="No delivery note" help="Reached the customer, but no delivery note for the truck in Ethos by the end of the next day." count={d.noDeliveryNote.length}>
          <table className="w-full text-sm">
            <tbody>
              {d.noDeliveryNote.map((n) => (
                <tr key={`${n.truck_id}-${n.reached_at}`} className="border-t border-slate-100">
                  <td className={`${td} font-semibold`}>{n.plate}</td>
                  <td className={td}>
                    {n.customer ? siteName(n.customer) : "customer"} {shortTime(n.reached_at)}
                    <span className="block text-xs text-slate-500">
                      <File name={n.job_file} /> · due {shortTime(n.due)}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        <Section id="delay" title="Client delay" help="Longer at the customer than the client's free hours (yesterday and today)." count={d.clientDelay.length}>
          <ul className="space-y-1 text-sm">
            {d.clientDelay.map((v) => (
              <li key={v.id}>
                <span className="font-semibold">{v.plate}</span> at {v.client ?? siteName(v.site)}: {hoursText(v.hours)}, {hoursText(v.over)} over
                <span className="block text-xs text-slate-500">
                  {shortTime(v.arrived_at)}
                  {v.ongoing ? " · still there" : ""} · free {hoursText(v.free_hours)}
                </span>
              </li>
            ))}
          </ul>
        </Section>

        <Section id="not-used" title="Truck not used" help={`No allocation and under ${s.parkedMaxKm} km all day (yesterday; today from ${s.noFileRedHour}:00). Trucks still out on a job are not counted.`} count={d.truckNotUsed.length}>
          <table className="w-full text-sm">
            <tbody>
              {d.truckNotUsed.map((t) => (
                <tr key={`${t.truck_id}-${t.date}`} className="border-t border-slate-100">
                  <td className={`${td} font-semibold`}>{t.plate}</td>
                  <td className={td}>{formatDate(t.date)}</td>
                  <td className={`${td} text-right`}>{fmt(t.km)} km</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        <Section id="file-no-truck" title="Job File, no truck" help={`An active Job File with no truck on it for ${s.fileNoTruckHours} hours.`} count={d.fileNoTruck.length}>
          <FilesTable rows={d.fileNoTruck} />
        </Section>

        <Section id="slips" title="Slip not in Ethos" help="A DN / slip number on the shift report that no Ethos delivery note carries (leading zeros ignored)." count={d.slipNotInEthos.length}>
          <table className="w-full text-sm">
            <tbody>
              {d.slipNotInEthos.map((t) => (
                <tr key={t.id} className="border-t border-slate-100">
                  <td className={`${td} font-semibold`}>{t.plate}</td>
                  <td className={td}>
                    {formatDate(t.date)} {t.shift}
                  </td>
                  <td className={`${td} font-mono`}>{t.dn}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        <Section id="unbilled" title="Delivered, not invoiced" help={`Delivery notes not fully billed ${s.unbilledAfterDays} days after their date, from ${formatDate(s.unbilledFrom)}, by Job File. From Ethos status and % billed; no amounts.`} count={d.unbilled.length}>
          <UnbilledTable rows={d.unbilled} />
        </Section>

        <Section title="Active Job Files" tone="info" help={`Open in Ethos and created, or delivered to, in the last ${s.activeFileDays} days. Delivered = Ethos's own delivered quantity, shown when all lines use the same unit.`} count={d.activeFiles.length}>
          <FilesTable rows={d.activeFiles} today />
        </Section>

        <Section title="Trucks without GPS" tone="info" help="Allocated today but have no GPS unit, so they can't be checked. Not the same as 'not moved'." count={d.noGps.length}>
          <ul className="text-sm">
            {d.noGps.map((t) => (
              <li key={t.truck_id}>
                <span className="font-semibold">{t.plate}</span> · <File name={t.job_file} />
              </li>
            ))}
          </ul>
        </Section>

        <details className="card mt-4">
          <summary className="cursor-pointer text-base font-bold">Old jobs to close ({d.oldFiles.length})</summary>
          <p className="text-xs text-slate-500">Still open in Ethos but nothing created or delivered for {s.activeFileDays} days.</p>
          {d.oldFiles.length > 0 && <div className="mt-2 overflow-x-auto"><FilesTable rows={d.oldFiles} /></div>}
        </details>

        <details className="card mt-4">
          <summary className="cursor-pointer text-base font-bold">Older notes not invoiced, before {formatDate(s.unbilledFrom)} ({d.unbilledOld.reduce((t, g) => t + g.notes, 0)})</summary>
          {d.unbilledOld.length > 0 && <div className="mt-2 overflow-x-auto"><UnbilledTable rows={d.unbilledOld} /></div>}
        </details>

        <details className="card mt-4">
          <summary className="cursor-pointer text-base font-bold">All jobs, last {s.showDays} days ({d.jobs.length})</summary>
          <table className="mt-2 w-full text-sm">
            <thead>
              <tr>
                <th className={th}>Truck</th>
                <th className={th}>Started</th>
                <th className={th}>Customer</th>
                <th className={th}>Ended</th>
                <th className={th}>Job File</th>
              </tr>
            </thead>
            <tbody>
              {d.jobs.map((j) => (
                <tr key={`${j.truck_id}-${j.started_at}`} className="border-t border-slate-100">
                  <td className={`${td} font-semibold`}>{j.plate}</td>
                  <td className={td}>
                    {shortTime(j.started_at)} <span className="text-xs text-slate-500">{START[j.start_reason]}</span>
                  </td>
                  <td className={td}>{j.customer ? `${siteName(j.customer)} ${shortTime(j.customer_at!)}` : ""}</td>
                  <td className={td}>{j.ended_at ? shortTime(j.ended_at) : <span className="text-slate-500">out</span>}</td>
                  <td className={td}>
                    {j.job_file ? <File name={j.job_file} /> : j.file_from_note ? <span className="text-xs">{j.file_from_note} (from note)</span> : j.lines.length ? <span className="text-amber-700">none</span> : <span className="text-red-700">not allocated</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </main>
    </>
  );
}
