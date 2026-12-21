"use client";
import { useMemo, useState, useTransition } from "react";
import { Combobox } from "@/components/combobox";
import type { Option } from "@/lib/allocation";
import { formatDate } from "@/lib/dates";
import { closest, isStrong, notOwnerReason, trailerPlate } from "@/lib/ethos-names";
import { importDriver, importTrailer, linkDriver, linkTrailer, mapName, mapNewClient, type MapState } from "./actions";

export type NameRow = {
  id: string; ethos_name: string; kind: "pending" | "owner" | "not_owner"; client_id: string | null; client_name: string | null;
  decided_by_name: string | null; decided_at: string | null; as_customer: number; as_consignee: number; last_seen: string | null;
};
/** A clean client name from an Ethos spelling: no account ending (" - 1", " - USD", " KES AC"). */
const cleanName = (s: string) => s.replace(/(\s*[-–]\s*[0-9]{1,2}|\s*[-–]?\s*(USD|KES)(\s+A\/?C)?)\s*$/i, "").replace(/[,.\s]+$/, "").replace(/\s+/g, " ").trim();
export type DriverRow = {
  ethos_id: string; ethos_name: string | null; notes: number; trips: number; last_seen: string | null; plates: string[] | null;
  truck_bases: string[] | null; driver_id: string | null; driver_name: string | null; linked_by_name: string | null; linked_at: string | null;
  ethos_phone?: string | null; ethos_status?: string | null; // from the Ethos Driver list (null before it is synced)
};
export type TrailerRow = {
  ethos_id: string; notes: number; trips: number; last_seen: string | null; plates: string[] | null;
  trailer_id: string | null; trailer_plate: string | null; linked_by_name: string | null; linked_at: string | null;
};
export type OpsDriver = { id: string; name: string; phone: string | null; base: string | null; ethosIds: string[] };
type Show = "waiting" | "done" | "all";

const btn = "rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-50";
const primary = `${btn} bg-brand-700 text-white`;
const plain = `${btn} border border-slate-300 bg-white text-slate-700`;
const when = (by: string | null, at: string | null) => (at ? `${by ?? "Someone"}, ${formatDate(at.slice(0, 10))}` : "");

function useSave() {
  const [state, setState] = useState<MapState>({});
  const [pending, start] = useTransition();
  return { state, pending, run: (f: () => Promise<MapState>) => start(async () => setState(await f())) };
}
function Msg({ state }: { state: MapState }) {
  if (state.error) return <p role="alert" className="mt-2 rounded bg-red-50 px-2 py-1 text-sm text-red-700">{state.error}</p>;
  if (state.ok) return <p role="status" className="mt-2 rounded bg-green-50 px-2 py-1 text-sm text-green-800">{state.ok}</p>;
  return null;
}
function Empty({ show }: { show: Show }) {
  return <p className="mt-4 rounded-lg bg-slate-50 px-3 py-4 text-center text-sm text-slate-600">{show === "waiting" ? "Nothing waiting." : "Nothing here yet."}</p>;
}
const card = "rounded-xl border border-slate-200 bg-white p-3 shadow-sm";

// ---------------------------------------------------------------------------
// Cargo owners
// ---------------------------------------------------------------------------
export function OwnersTab({ rows, show, clients }: { rows: NameRow[]; show: Show; clients: Option[] }) {
  const list = rows.filter((r) => (show === "all" ? true : show === "waiting" ? r.kind === "pending" : r.kind !== "pending"));
  if (!list.length) return <Empty show={show} />;
  return (
    <ul className="mt-3 grid gap-2" data-testid="owners">
      {list.map((r) => <OwnerCard key={r.id} row={r} clients={clients} />)}
    </ul>
  );
}

function OwnerCard({ row, clients }: { row: NameRow; clients: Option[] }) {
  const { state, pending, run } = useSave();
  const [other, setOther] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState(() => cleanName(row.ethos_name));
  const sug = useMemo(() => closest(row.ethos_name, clients, (c) => c.label), [row.ethos_name, clients]);
  const not = notOwnerReason(row.ethos_name);
  const used = [row.as_customer ? `customer ${row.as_customer}×` : "", row.as_consignee ? `consignee ${row.as_consignee}×` : ""].filter(Boolean).join(", ");
  return (
    <li className={card}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <p className="break-words font-semibold">{row.ethos_name}</p>
        <p className="text-xs text-slate-500">
          {used || "not used yet"}
          {row.last_seen && ` · last ${formatDate(row.last_seen)}`}
        </p>
      </div>
      {row.kind !== "pending" ? (
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-sm">
          <p>
            {row.kind === "owner" ? <>= <b>{row.client_name}</b></> : <b>Not a cargo owner</b>}
            <span className="text-xs text-slate-500">
              {" · "}
              {row.decided_at && !row.decided_by_name
                ? `same company as another spelling (automatic), ${formatDate(row.decided_at.slice(0, 10))}`
                : when(row.decided_by_name, row.decided_at)}
            </span>
          </p>
          <button className={plain} disabled={pending} onClick={() => run(() => mapName(row.id, "pending", null, row.ethos_name))}>Undo</button>
        </div>
      ) : (
        <div className="mt-2 grid gap-2">
          {not ? (
            <p className="text-sm">Suggested: <b>not a cargo owner</b> ({not})</p>
          ) : sug ? (
            <p className="text-sm">
              {isStrong(sug) ? "Suggested" : "Closest (check it)"}: <b>{sug.item.label}</b> <span className="text-xs text-slate-500">{sug.exact ? "(same name)" : `(${Math.round(sug.score * 100)}% alike)`}</span>
            </p>
          ) : (
            <p className="text-sm text-slate-600">No close client in Ops.</p>
          )}
          <div className="flex flex-wrap gap-2">
            {not ? (
              <button className={primary} disabled={pending} onClick={() => run(() => mapName(row.id, "not_owner", null, row.ethos_name))}>Yes, not a cargo owner</button>
            ) : sug && isStrong(sug) ? (
              <button className={primary} disabled={pending} onClick={() => run(() => mapName(row.id, "owner", sug.item.id, row.ethos_name))}>Yes, {sug.item.label}</button>
            ) : null}
            <button className={plain} disabled={pending} onClick={() => setChoosing((c) => !c)}>Another client…</button>
            <button className={plain} disabled={pending} onClick={() => setAdding((a) => !a)}>New client…</button>
            {!not && <button className={plain} disabled={pending} onClick={() => run(() => mapName(row.id, "not_owner", null, row.ethos_name))}>Not a cargo owner</button>}
          </div>
          {adding && (
            <div className="flex flex-wrap items-end gap-2">
              <label className="grid min-w-0 flex-1 gap-1 text-sm">
                <span className="font-medium">New client&apos;s name</span>
                <input className="input" value={newName} onChange={(e) => setNewName(e.target.value)} />
              </label>
              <button className={primary} disabled={pending || newName.trim().length < 2} onClick={() => run(() => mapNewClient(row.id, newName, row.ethos_name))}>Add and link</button>
            </div>
          )}
          {choosing && (
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-0 flex-1">
                <Combobox label="Client" options={clients} value={other} onChange={setOther} placeholder="Type a client" />
              </div>
              <button className={primary} disabled={pending || !other} onClick={() => other && run(() => mapName(row.id, "owner", other, row.ethos_name))}>Save</button>
            </div>
          )}
        </div>
      )}
      <Msg state={state} />
    </li>
  );
}

// ---------------------------------------------------------------------------
// Drivers
// ---------------------------------------------------------------------------
export function DriversTab({ rows, show, ops, bases }: { rows: DriverRow[]; show: Show; ops: OpsDriver[]; bases: Option[] }) {
  const list = rows.filter((r) => (show === "all" ? true : show === "waiting" ? !r.driver_id : !!r.driver_id));
  const unlinked = ops.filter((d) => !d.ethosIds.length);
  const baseName = (id: string | null) => bases.find((b) => b.id === id)?.label ?? null;
  return (
    <>
      {list.length ? (
        <ul className="mt-3 grid gap-2" data-testid="drivers">
          {list.map((r) => <DriverCard key={r.ethos_id} row={r} ops={ops} bases={bases} baseName={baseName} />)}
        </ul>
      ) : (
        <Empty show={show} />
      )}
      {show !== "done" && unlinked.length > 0 && (
        <section className="mt-6">
          <h2 className="font-semibold">Ops drivers with no Ethos ID ({unlinked.length})</h2>
          <p className="text-sm text-slate-600">For checking only. Link them from the Ethos driver above.</p>
          <ul className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white text-sm">
            {unlinked.map((d) => {
              const c = closest(d.name, rows, (r) => r.ethos_name ?? "");
              return (
                <li key={d.id} className="px-3 py-2">
                  <b>{d.name}</b>
                  <span className="text-slate-500"> · {d.phone ?? "no phone"} · {baseName(d.base) ?? "no base"}</span>
                  <br />
                  <span className="text-xs text-slate-600">Closest in Ethos: {c ? `${c.item.ethos_name} (${c.item.ethos_id})` : "none"}</span>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}

function DriverCard({ row, ops, bases, baseName }: { row: DriverRow; ops: OpsDriver[]; bases: Option[]; baseName: (id: string | null) => string | null }) {
  const { state, pending, run } = useSave();
  const [mode, setMode] = useState<"" | "other" | "import">("");
  const [other, setOther] = useState<string | null>(null);
  const [name, setName] = useState(row.ethos_name ?? "");
  const [phone, setPhone] = useState(row.ethos_phone ?? "");
  const [base, setBase] = useState("");
  const sug = useMemo(() => closest(row.ethos_name ?? "", ops, (d) => d.name), [row.ethos_name, ops]);
  const opts = useMemo(() => ops.map((d) => ({ id: d.id, label: d.name, hint: [d.phone, baseName(d.base)].filter(Boolean).join(" · ") })), [ops, baseName]);
  return (
    <li className={card}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <p className="font-semibold">{row.ethos_name ?? "(no name)"} <span className="text-xs font-normal text-slate-500">{row.ethos_id}</span></p>
        <p className="text-xs text-slate-500">{row.notes} notes · {row.trips} trips{row.last_seen && ` · last ${formatDate(row.last_seen)}`}</p>
      </div>
      {(row.ethos_phone || row.ethos_status) && (
        <p className="text-xs text-slate-600" data-testid="ethos-driver-info">
          In Ethos: {row.ethos_phone ?? "no phone"}
          {row.ethos_status && row.ethos_status !== "Active" ? <span className="ml-1 rounded bg-amber-100 px-1 text-amber-900">{row.ethos_status}</span> : row.ethos_status ? " · Active" : ""}
        </p>
      )}
      {!!row.plates?.length && (
        <p className="text-xs text-slate-600">
          Trucks: {row.plates.join(", ")}
          {!!row.truck_bases?.length && ` (${row.truck_bases.map((b) => baseName(b) ?? b).join(", ")} trucks)`}
        </p>
      )}
      {row.driver_id ? (
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-sm">
          <p>= <b>{row.driver_name}</b><span className="text-xs text-slate-500"> · {when(row.linked_by_name, row.linked_at)}</span></p>
          <button className={plain} disabled={pending} onClick={() => run(() => linkDriver(row.ethos_id, null, null))}>Unlink</button>
        </div>
      ) : (
        <div className="mt-2 grid gap-2">
          {sug ? (
            <p className="text-sm">
              Closest in Ops: <b>{sug.item.name}</b>{" "}
              <span className="text-xs text-slate-500">
                {sug.item.phone ?? "no phone"} · {baseName(sug.item.base) ?? "no base"} · {sug.exact ? "same name" : `${Math.round(sug.score * 100)}% alike`}
                {sug.item.ethosIds.length > 0 && ` · already has ${sug.item.ethosIds.join(", ")}`}
              </span>
            </p>
          ) : (
            <p className="text-sm text-slate-600">No close driver in Ops.</p>
          )}
          <div className="flex flex-wrap gap-2">
            {sug && isStrong(sug) && <button className={primary} disabled={pending} onClick={() => run(() => linkDriver(row.ethos_id, sug.item.id, row.ethos_name))}>Yes, {sug.item.name}</button>}
            <button className={plain} disabled={pending} onClick={() => setMode(mode === "other" ? "" : "other")}>Another driver…</button>
            <button className={plain} disabled={pending} onClick={() => setMode(mode === "import" ? "" : "import")}>Add to Ops…</button>
          </div>
          {mode === "other" && (
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-0 flex-1"><Combobox label="Driver" options={opts} value={other} onChange={setOther} placeholder="Type a name" /></div>
              <button className={primary} disabled={pending || !other} onClick={() => other && run(() => linkDriver(row.ethos_id, other, row.ethos_name))}>Link</button>
            </div>
          )}
          {mode === "import" && (
            <div className="grid gap-2 rounded-lg bg-slate-50 p-2 sm:grid-cols-3">
              <div><label className="label">Name</label><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></div>
              <div><label className="label">Phone</label><input className="input" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></div>
              <div>
                <label className="label">Base</label>
                <select className="input" value={base} onChange={(e) => setBase(e.target.value)}>
                  <option value="">No base</option>
                  {bases.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
                </select>
              </div>
              <button className={`${primary} sm:col-span-3`} disabled={pending || !name.trim()} onClick={() => run(() => importDriver(row.ethos_id, name, phone || null, base || null))}>
                Add {name.trim() || "driver"} and link
              </button>
            </div>
          )}
        </div>
      )}
      <Msg state={state} />
    </li>
  );
}

// ---------------------------------------------------------------------------
// Trailers
// ---------------------------------------------------------------------------
export function TrailersTab({ rows, show, ops }: { rows: TrailerRow[]; show: Show; ops: Option[] }) {
  const list = rows.filter((r) => (show === "all" ? true : show === "waiting" ? !r.trailer_id : !!r.trailer_id));
  if (!list.length) return <Empty show={show} />;
  return (
    <ul className="mt-3 grid gap-2" data-testid="trailers">
      {list.map((r) => <TrailerCard key={r.ethos_id} row={r} ops={ops} />)}
    </ul>
  );
}

function TrailerCard({ row, ops }: { row: TrailerRow; ops: Option[] }) {
  const { state, pending, run } = useSave();
  const [other, setOther] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const same = ops.find((t) => t.label === trailerPlate(row.ethos_id));
  const plateOk = /^[A-Z0-9]{3,12}$/.test(trailerPlate(row.ethos_id));
  return (
    <li className={card}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <p className="font-semibold">{row.ethos_id}</p>
        <p className="text-xs text-slate-500">{row.notes} notes · {row.trips} trips{row.last_seen && ` · last ${formatDate(row.last_seen)}`}</p>
      </div>
      {!!row.plates?.length && <p className="text-xs text-slate-600">Behind: {row.plates.join(", ")}</p>}
      {row.trailer_id ? (
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-sm">
          <p>= <b>{row.trailer_plate}</b><span className="text-xs text-slate-500"> · {when(row.linked_by_name, row.linked_at)}</span></p>
          <button className={plain} disabled={pending} onClick={() => run(() => linkTrailer(row.ethos_id, null))}>Unlink</button>
        </div>
      ) : (
        <div className="mt-2 grid gap-2">
          <p className="text-sm">{same ? <>Same plate in Ops: <b>{same.label}</b></> : "Not in Ops."}</p>
          <div className="flex flex-wrap gap-2">
            {same ? (
              <button className={primary} disabled={pending} onClick={() => run(() => linkTrailer(row.ethos_id, same.id))}>Yes, {same.label}</button>
            ) : (
              plateOk && <button className={primary} disabled={pending} onClick={() => run(() => importTrailer(row.ethos_id))}>Add {trailerPlate(row.ethos_id)} to Ops</button>
            )}
            <button className={plain} disabled={pending} onClick={() => setChoosing((c) => !c)}>Another trailer…</button>
          </div>
          {choosing && (
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-0 flex-1"><Combobox label="Trailer" options={ops} value={other} onChange={setOther} placeholder="Type a plate" compact /></div>
              <button className={primary} disabled={pending || !other} onClick={() => other && run(() => linkTrailer(row.ethos_id, other))}>Link</button>
            </div>
          )}
        </div>
      )}
      <Msg state={state} />
    </li>
  );
}
