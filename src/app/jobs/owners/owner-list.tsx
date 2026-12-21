"use client";
import { useState, useTransition } from "react";
import { Combobox } from "@/components/combobox";
import { formatDate } from "@/lib/dates";
import { setFileOwner, type OwnerState } from "./actions";

export type FileOwnerRow = {
  name: string; status: string | null; created: string | null;
  payer: string | null; payer_kind: string; consignee: string | null; consignee_kind: string | null;
  owner_id: string | null; owner_name: string | null; owner_from: "staff" | "customer" | "consignee" | null;
  rule_owner_name: string | null; other_name: string | null; allocated_to: string | null;
  set_by_name: string | null; set_at: string | null; reason: string | null;
  state: "check" | "not_known" | "set_by_staff" | "ok";
};
type Opt = { id: string; label: string };

const KIND: Record<string, string> = { owner: "client", not_owner: "not a cargo owner", pending: "not linked yet" };
const FROM: Record<string, string> = { customer: "from the customer", consignee: "from the consignee", staff: "set by job control" };
const btn = "rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-50";

export function OwnerList({ rows, clients }: { rows: FileOwnerRow[]; clients: Opt[] }) {
  if (!rows.length) return <p className="mt-4 rounded-lg bg-slate-50 px-3 py-4 text-center text-sm text-slate-600">Nothing here ✓</p>;
  return (
    <ul className="mt-3 grid gap-2" data-testid="file-owners">
      {rows.map((r) => <OwnerCard key={r.name} row={r} clients={clients} />)}
    </ul>
  );
}

function OwnerCard({ row, clients }: { row: FileOwnerRow; clients: Opt[] }) {
  const [open, setOpen] = useState(false);
  const [client, setClient] = useState<string | null>(row.owner_id);
  const [reason, setReason] = useState(row.reason ?? "");
  const [msg, setMsg] = useState<OwnerState>({});
  const [pending, start] = useTransition();
  const save = (c: string | null) => start(async () => { const r = await setFileOwner(row.name, c, reason); setMsg(r); if (r.ok) setOpen(false); });
  const why =
    row.state === "check"
      ? row.other_name
        ? `Customer and consignee are different clients (${row.rule_owner_name} / ${row.other_name}).`
        : `Trucks were allocated to ${row.allocated_to}, not ${row.owner_name}.`
      : row.state === "not_known"
        ? "Neither the customer nor the consignee is linked to a client."
        : null;
  return (
    <li className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm" data-file={row.name}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <p className="font-mono text-sm font-semibold">{row.name}</p>
        <p className="text-xs text-slate-500">{row.status ?? ""}{row.created ? ` · opened ${formatDate(row.created)}` : ""}</p>
      </div>
      <dl className="mt-1 grid gap-0.5 text-sm">
        <div><dt className="inline text-slate-500">Payer (customer): </dt><dd className="inline break-words">{row.payer ?? "—"} <span className="text-xs text-slate-500">({KIND[row.payer_kind] ?? row.payer_kind})</span></dd></div>
        <div><dt className="inline text-slate-500">Consignee: </dt><dd className="inline break-words">{row.consignee ?? "none"}{row.consignee_kind && <span className="text-xs text-slate-500"> ({KIND[row.consignee_kind] ?? row.consignee_kind})</span>}</dd></div>
        <div>
          <dt className="inline text-slate-500">Cargo owner: </dt>
          <dd className="inline">
            {row.owner_name ? <b>{row.owner_name}</b> : <b className="text-amber-800">not known</b>}
            {row.owner_from && <span className="text-xs text-slate-500"> · {FROM[row.owner_from]}</span>}
            {row.owner_from === "staff" && (
              <span className="block text-xs text-slate-500">
                {row.set_by_name ?? "Someone"}, {row.set_at ? formatDate(row.set_at.slice(0, 10)) : ""}{row.reason ? ` · “${row.reason}”` : ""}
                {row.rule_owner_name ? ` · the rule says ${row.rule_owner_name}` : ""}
              </span>
            )}
          </dd>
        </div>
        {row.allocated_to && <div className="text-xs text-slate-500">Allocated to: {row.allocated_to}</div>}
      </dl>
      {why && <p className="mt-1 rounded bg-amber-50 px-2 py-1 text-sm text-amber-900">⚠ {why}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        <button className={`${btn} border border-slate-300 bg-white text-slate-700`} disabled={pending} onClick={() => setOpen((o) => !o)}>
          {row.owner_from === "staff" ? "Change owner…" : "Set owner…"}
        </button>
        {row.owner_from === "staff" && (
          <button className={`${btn} border border-slate-300 bg-white text-slate-700`} disabled={pending} onClick={() => save(null)}>Use the rule again</button>
        )}
      </div>
      {open && (
        <div className="mt-2 grid gap-2">
          <Combobox label="Cargo owner" options={clients} value={client} onChange={setClient} placeholder="Type a client" />
          <label className="grid gap-1 text-sm">
            <span className="font-medium">Why (optional)</span>
            <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Apex pays, Roofings owns the cargo" />
          </label>
          <button className={`${btn} bg-brand-700 text-white`} disabled={pending || !client} onClick={() => save(client)}>Save owner</button>
        </div>
      )}
      {msg.error && <p role="alert" className="mt-2 rounded bg-red-50 px-2 py-1 text-sm text-red-700">{msg.error}</p>}
      {msg.ok && <p role="status" className="mt-2 rounded bg-green-50 px-2 py-1 text-sm text-green-800">{msg.ok}</p>}
    </li>
  );
}
