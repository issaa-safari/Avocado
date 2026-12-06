// Small server-rendered charts: one series, one colour, hover tooltip per bar,
// and a "Show as table" view under each chart.
import { niceScale } from "@/lib/dashboard";

const W = 640;
const H = 170;
const PAD = { l: 32, r: 8, t: 10, b: 22 };

/** Bar with a 4px rounded top, anchored on the baseline. */
function barPath(x: number, y: number, w: number, h: number): string {
  if (h <= 0) return "";
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

export type BarDatum = { key: string; label: string; short: string; value: number };

export function ColumnChart({
  title,
  data,
  unit,
  valueLabel,
  summary = "total",
}: {
  /** "total" for counts that add up (trips); "average" for daily levels (idle trucks) */
  summary?: "total" | "average";
  title: string;
  data: BarDatum[];
  /** e.g. "trips" — used in tooltips */
  unit: string;
  /** column heading in the table view */
  valueLabel: string;
}) {
  const max = Math.max(0, ...data.map((d) => d.value));
  const { top, ticks } = niceScale(max);
  const iw = W - PAD.l - PAD.r;
  const ih = H - PAD.t - PAD.b;
  const slot = iw / Math.max(1, data.length);
  const bw = Math.max(2, Math.min(22, slot - 2)); // 2px gap between bars at least
  const y = (v: number) => PAD.t + ih - (v / top) * ih;
  const every = Math.ceil(data.length / 8); // at most ~8 date labels
  const total = data.reduce((s, d) => s + d.value, 0);

  return (
    <figure className="card">
      <figcaption className="flex items-baseline justify-between gap-2">
        <span className="font-semibold">{title}</span>
        <span className="text-sm text-slate-500">
          {summary === "total" ? `Total ${total}` : `Average ${data.length ? Math.round((total / data.length) * 10) / 10 : 0} a day`}
        </span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} className="mt-2 h-auto w-full" role="img" aria-label={`${title}, bar chart`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} stroke={t === 0 ? "#94a3b8" : "#e2e8f0"} strokeWidth={1} />
            <text x={PAD.l - 6} y={y(t) + 4} textAnchor="end" fontSize={11} fill="#64748b">
              {t}
            </text>
          </g>
        ))}
        {data.map((d, i) => {
          const x = PAD.l + i * slot + (slot - bw) / 2;
          return (
            <g key={d.key} className="group">
              <title>{`${d.label}: ${d.value} ${unit}`}</title>
              {/* hit target: the whole column */}
              <rect x={PAD.l + i * slot} y={PAD.t} width={slot} height={ih} fill="transparent" className="group-hover:fill-slate-100" />
              <path d={barPath(x, y(d.value), bw, (d.value / top) * ih)} className="fill-brand-600 group-hover:fill-brand-900" />
              {i % every === 0 && (
                <text x={PAD.l + i * slot + slot / 2} y={H - 6} textAnchor="middle" fontSize={11} fill="#64748b">
                  {d.short}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <details className="mt-2 text-sm">
        <summary className="cursor-pointer text-brand-700">Show as table</summary>
        <table className="mt-2 w-full">
          <thead>
            <tr className="text-left text-slate-500">
              <th className="py-1 font-medium">Day</th>
              <th className="py-1 text-right font-medium">{valueLabel}</th>
            </tr>
          </thead>
          <tbody>
            {data.map((d) => (
              <tr key={d.key} className="border-t border-slate-100">
                <td className="py-1">{d.label}</td>
                <td className="py-1 text-right tabular-nums">{d.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

/** Ranked horizontal bars (top trucks, clients). Labels and numbers are text, bars carry the size. */
export function RankChart({
  title,
  rows,
  unit,
  empty,
  limit = 10,
}: {
  title: string;
  rows: { label: string; value: number; note?: string }[];
  unit: string;
  empty: string;
  limit?: number;
}) {
  const shown = rows.slice(0, limit);
  const max = Math.max(1, ...shown.map((r) => r.value));
  return (
    <figure className="card">
      <figcaption className="font-semibold">{title}</figcaption>
      {!shown.length ? (
        <p className="mt-2 text-sm text-slate-500">{empty}</p>
      ) : (
        <ol className="mt-3 space-y-2">
          {shown.map((r) => (
            <li key={r.label} title={`${r.label}: ${r.value} ${unit}${r.note ? ` (${r.note})` : ""}`} className="group text-sm">
              <div className="flex justify-between gap-2">
                <span className="truncate">{r.label}</span>
                <span className="tabular-nums text-slate-700">
                  {r.value}
                  {r.note && <span className="text-slate-400"> · {r.note}</span>}
                </span>
              </div>
              <div className="mt-1 h-2 rounded-r bg-slate-100">
                <div className="h-2 rounded-r bg-brand-600 group-hover:bg-brand-900" style={{ width: `${(r.value / max) * 100}%` }} />
              </div>
            </li>
          ))}
        </ol>
      )}
      {rows.length > limit && <p className="mt-2 text-xs text-slate-500">Top {limit} of {rows.length}.</p>}
    </figure>
  );
}
