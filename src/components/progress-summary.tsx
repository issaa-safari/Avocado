import { formatDate } from "@/lib/dates";
import { finishedText, siteTimeText, sourceText, stepLabel, stepTimes, whenText, type TruckProgress } from "@/lib/progress";

/** Read-only: where each truck on a delivery job is, time at the client, and trucks still out from earlier days. */
export function ProgressSummary({ rows, date }: { rows: TruckProgress[]; date: string }) {
  const today = rows.filter((r) => !r.still_out);
  const out = rows.filter((r) => r.still_out);
  if (!rows.length) return null;
  return (
    <section aria-label="Truck progress" className="mt-4 space-y-3">
      {out.length > 0 && (
        <div className="rounded-lg border-2 border-amber-300 bg-amber-50 p-3">
          <h2 className="font-semibold text-amber-900">Still out from earlier days ({out.length})</h2>
          <ul className="mt-1 divide-y divide-amber-200 text-sm">
            {out.map((p) => (
              <Row key={p.line_id} p={p} date={date} />
            ))}
          </ul>
        </div>
      )}
      {today.length > 0 && (
        <details className="card" open={today.length <= 12}>
          <summary className="cursor-pointer font-semibold">Truck progress ({today.length})</summary>
          <ul className="mt-1 divide-y divide-slate-100 text-sm">
            {today.map((p) => (
              <Row key={p.line_id} p={p} date={date} />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function Row({ p, date }: { p: TruckProgress; date: string }) {
  const cur = stepTimes(p.steps)[p.step];
  const site = siteTimeText(p);
  const done = finishedText(p);
  return (
    <li className="py-2">
      <p>
        <span className="font-semibold">{p.plate}</span>
        {p.still_out ? <span className="text-amber-900"> · from {formatDate(p.line_date)}</span> : null}
        {p.client ? <span className="text-slate-600"> · {p.client}</span> : null}
      </p>
      <p>
        <span className="font-medium">{stepLabel(p.step)}</span>
        {cur && (
          <span className="text-slate-600">
            {" "}
            {whenText(cur.at, date)} · {sourceText(cur)}
          </span>
        )}
        {p.problem && <span className="ml-2 rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-800">{p.problem}</span>}
      </p>
      {done && <p className="text-xs text-green-800">{done}</p>}
      {site && <p className="text-xs text-slate-700">{site}{p.site_name && p.site_time_source === "gps" ? ` · ${p.site_name}` : ""}</p>}
      {p.hints.map((h) => (
        <p key={h} className="text-xs text-amber-800">
          ⚠ {h}
        </p>
      ))}
    </li>
  );
}
