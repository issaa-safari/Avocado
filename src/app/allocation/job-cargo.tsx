"use client";
import { useEffect, useId, useMemo, useState } from "react";
import { Combobox, type ComboOption } from "@/components/combobox";
import { emptyDetails, type JobDetails, type JobDraft, type JobFileInfo, type MasterData } from "@/lib/allocation";
import { countText } from "@/lib/allocation-changes";
import { jobFileFind } from "./actions";

type Props = {
  job: JobDraft;
  master: MasterData;
  onChange: (patch: Partial<JobDraft>) => void;
  error?: string;
};

/** What a different cargo owner would clear, asked before it happens. */
type OwnerChange = { clientId: string | null; clears: string[]; keepFile: boolean; siteIds: number[] };

export const PAYER_TBC = "Finance to confirm";

/**
 * Stage 2: "Whose cargo?" first, then its Job File (one search box), the payer (read only), the
 * other choices (No Job File yet / Not sure which file / Client not known) and the exact sites.
 */
export function JobCargo({ job, master, onChange, error }: Props) {
  const d: JobDetails = job.details ?? emptyDetails();
  const uid = useId();
  const [q, setQ] = useState("");
  const [allOwners, setAllOwners] = useState(false);
  const [found, setHits] = useState<JobFileInfo[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [ask, setAsk] = useState<OwnerChange | null>(null);
  const [open, setOpen] = useState(false);

  const clientName = (id: string | null) => (id ? master.clients.find((c) => c.id === id)?.label : undefined);
  const owner = job.client_id;
  const filterOwner = owner && !allOwners ? owner : null;
  const fileChosen = d.job_file !== undefined && d.job_file !== null;
  const showSearch = open || (!fileChosen && !d.job_file_state && d.job_file !== undefined);
  // nothing to list until an owner is chosen or two letters are typed
  const hits = !filterOwner && q.trim().length < 2 ? null : found;

  // search as you type (owner's files only, unless "all owners")
  useEffect(() => {
    if (!showSearch) return;
    if (!filterOwner && q.trim().length < 2) return;
    let live = true;
    const t = setTimeout(async () => {
      setSearching(true);
      try {
        const r = await jobFileFind(q, filterOwner);
        if (!live) return;
        setHits(r.items);
        setSearchError(r.ok ? null : "Could not search Job Files.");
      } catch {
        if (live) setSearchError("No network: could not search Job Files.");
      } finally {
        if (live) setSearching(false);
      }
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, filterOwner, showSearch]);

  const setDetails = (patch: Partial<JobDetails>, jobPatch: Partial<JobDraft> = {}) =>
    onChange({ ...jobPatch, details: { ...d, ...patch } });

  // ---- whose cargo ---------------------------------------------------------
  const ownerOptions: ComboOption[] = useMemo(() => {
    const files = master.ownerFiles ?? {};
    return [...master.clients]
      .sort((a, b) => (files[b.id] ? 1 : 0) - (files[a.id] ? 1 : 0) || a.label.localeCompare(b.label))
      .map((c) => ({ id: c.id, label: c.label, hint: files[c.id] ? countText(files[c.id], "open Job File") : "No open Job File" }));
  }, [master.clients, master.ownerFiles]);

  const siteName = (id: number) => master.sites?.find((s) => s.id === id)?.label ?? `Site ${id}`;
  const siteFits = (id: number, client: string | null) => {
    const s = master.sites?.find((x) => x.id === id);
    return !s || !s.client_ids.length || (!!client && s.client_ids.includes(client));
  };

  function chooseOwner(clientId: string | null) {
    setProblem(null);
    if (clientId === owner) return;
    const info = d.file_info;
    const keepFile = !fileChosen || !info || !info.owner_ids.length || (!!clientId && info.owner_ids.includes(clientId));
    const siteIds = d.site_ids.filter((s) => siteFits(s, clientId));
    const clears = [
      ...(keepFile ? [] : [`Job File ${d.job_file}`]),
      ...d.site_ids.filter((s) => !siteIds.includes(s)).map((s) => `site ${siteName(s)}`),
    ];
    const change = { clientId, clears, keepFile, siteIds };
    if (clears.length && owner) setAsk(change);
    else applyOwner(change);
  }

  function applyOwner(c: OwnerChange) {
    setAsk(null);
    setAllOwners(false);
    setQ("");
    setDetails(
      {
        client_unknown: c.clientId ? false : d.client_unknown,
        instruction_by: c.clientId ? "" : d.instruction_by,
        site_ids: c.siteIds,
        ...(c.keepFile ? {} : { job_file: null, file_info: null }),
      },
      { client_id: c.clientId },
    );
    if (!c.keepFile) setOpen(true);
  }

  // ---- Job File ------------------------------------------------------------
  function chooseFile(f: JobFileInfo) {
    setProblem(null);
    if (owner && f.owner_ids.length && !f.owner_ids.includes(owner)) {
      setProblem(`${f.name} is cargo of ${f.owner_names}, not ${clientName(owner)}. Change "Whose cargo?" first.`);
      return;
    }
    // Job File first: it fills in the cargo owner
    const newOwner = !owner && f.owner_ids.length === 1 ? f.owner_ids[0] : owner;
    const siteIds = d.site_ids.filter((s) => siteFits(s, newOwner));
    setOpen(false);
    setQ("");
    setDetails(
      { job_file: f.name, file_info: f, job_file_state: null, site_ids: siteIds, ...(newOwner ? { client_unknown: false, instruction_by: "" } : {}) },
      { client_id: newOwner },
    );
  }

  const chooseState = (state: "none_yet" | "not_sure") => {
    setProblem(null);
    setOpen(false);
    setDetails({ job_file: null, file_info: null, job_file_state: d.job_file_state === state ? null : state });
  };

  // only one open file for this owner: suggest it (staff confirm)
  const onlyOne = owner && !allOwners && !q.trim() && hits?.length === 1 && !fileChosen ? hits[0] : null;
  const payers = new Set((hits ?? []).map((h) => h.payer ?? ""));

  // ---- sites ---------------------------------------------------------------
  const siteOptions: ComboOption[] = useMemo(() => {
    const list = (master.sites ?? []).filter((s) => !d.site_ids.includes(s.id));
    const mine = (s: { client_ids: string[] }) => !!owner && s.client_ids.includes(owner);
    return list
      .sort((a, b) => Number(mine(b)) - Number(mine(a)) || a.label.localeCompare(b.label))
      .map((s) => ({
        id: String(s.id),
        label: s.label,
        hint: mine(s) ? `${clientName(owner)} site` : s.client_ids.length ? s.client_ids.map(clientName).filter(Boolean).join(", ") : undefined,
      }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [master.sites, master.clients, d.site_ids, owner]);

  return (
    <div className="space-y-3 sm:col-span-2">
      <div>
        <Combobox label="Whose cargo?" options={ownerOptions} value={owner} onChange={chooseOwner} placeholder="Cargo owner…" error={error} />
        {!owner && (
          <label className="mt-2 flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={d.client_unknown}
              onChange={(e) => setDetails({ client_unknown: e.target.checked, instruction_by: e.target.checked ? d.instruction_by : "" })}
            />
            Client not known
          </label>
        )}
        {d.client_unknown && !owner && (
          <div className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            <label className="label" htmlFor={`${uid}-instr`}>
              Who gave the instruction?
            </label>
            <input
              id={`${uid}-instr`}
              className="input"
              value={d.instruction_by}
              maxLength={120}
              placeholder="e.g. Ops manager, by phone"
              onChange={(e) => setDetails({ instruction_by: e.target.value })}
            />
            <p className="mt-1">Choose From and To below. The truck can leave; job control is told today.</p>
          </div>
        )}
      </div>

      {ask && (
        <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <p>
            {ask.clientId ? `Change the cargo owner to ${clientName(ask.clientId)}?` : "Remove the cargo owner?"} This clears{" "}
            {ask.clears.join(" and ")}, which {ask.clears.length === 1 ? "doesn't" : "don't"} fit.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className="btn-primary min-h-10 py-2" onClick={() => applyOwner(ask)}>
              Change and clear
            </button>
            <button type="button" className="btn-secondary min-h-10 py-2" onClick={() => setAsk(null)}>
              Keep {clientName(owner)}
            </button>
          </div>
        </div>
      )}

      <div className="rounded-lg border border-slate-200 p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="label mb-0">Job File</span>
          {(fileChosen || d.job_file_state || d.job_file === undefined) && !open && (
            <button type="button" className="text-sm font-semibold text-brand-700" onClick={() => setOpen(true)}>
              Change
            </button>
          )}
        </div>

        {fileChosen && !open && (
          <div className="mt-1 text-sm">
            <p className="font-mono font-semibold">{d.job_file}</p>
            <p className="text-slate-700">
              Payer: <span className="font-medium">{d.file_info?.payer ?? "—"}</span>
              {d.file_info?.owner_names ? ` · Cargo of ${d.file_info.owner_names}` : ""}
            </p>
            {d.file_info && !d.file_info.owner_ids.length && (
              <p className="text-amber-800">This file&apos;s owner isn&apos;t linked to a client yet. Job control will check it.</p>
            )}
            {d.file_info && (
              <p className="text-xs text-slate-500">
                {[d.file_info.bl_number ? `BL ${d.file_info.bl_number}` : null, d.file_info.containers, d.file_info.description].filter(Boolean).join(" · ")}
              </p>
            )}
            <p className="mt-1 text-xs text-slate-500">Goes on every truck of this job.</p>
          </div>
        )}
        {!fileChosen && d.job_file_state && !open && (
          <p className="mt-1 text-sm text-amber-900">
            {d.job_file_state === "none_yet" ? `No Job File yet · Payer: ${PAYER_TBC}` : "Not sure which Job File"}
            <span className="block text-xs text-slate-600">The truck can leave. Job control is told today.</span>
          </p>
        )}
        {d.job_file === undefined && !open && (
          <p className="mt-1 text-sm text-slate-600">The trucks have different Job Files. Change it here to set one for all of them.</p>
        )}

        {showSearch && (
          <div className="mt-2">
            <label className="sr-only" htmlFor={`${uid}-jf`}>
              Search Job Files
            </label>
            <input
              id={`${uid}-jf`}
              className="input py-2"
              value={q}
              placeholder={filterOwner ? `Search ${clientName(filterOwner)}'s files…` : "Owner, Job File, BL, container, vessel…"}
              onChange={(e) => setQ(e.target.value)}
            />
            {owner && (
              <label className="mt-1 flex items-center gap-2 text-xs text-slate-600">
                <input type="checkbox" checked={allOwners} onChange={(e) => setAllOwners(e.target.checked)} />
                Search every owner&apos;s files
              </label>
            )}
            {onlyOne && (
              <div className="mt-2 rounded-lg border border-brand-100 bg-brand-50 p-2 text-sm">
                <p>
                  {clientName(owner)} has one open Job File: <span className="font-mono font-semibold">{onlyOne.name}</span>
                  {onlyOne.payer ? ` (payer ${onlyOne.payer})` : ""}.
                </p>
                <button type="button" className="btn-primary mt-2 min-h-10 py-2" onClick={() => chooseFile(onlyOne)}>
                  Use {onlyOne.name}
                </button>
              </div>
            )}
            {hits && !onlyOne && (
              <ul className="mt-2 max-h-64 divide-y divide-slate-100 overflow-auto rounded border border-slate-200 bg-white">
                {hits.map((h) => (
                  <li key={h.name}>
                    <button type="button" className="w-full p-2 text-left hover:bg-brand-50" onClick={() => chooseFile(h)}>
                      <span className="font-mono text-xs font-semibold">{h.name}</span>
                      {h.used_days > 0 && <span className="ml-1 text-xs text-green-800">· used recently</span>}
                      <span className="block text-xs text-slate-700">
                        {h.owner_names ?? h.consignee ?? "Owner not linked"}
                        {/* one owner, several payers: the payer beside each file */}
                        {(payers.size > 1 || !filterOwner) && h.payer ? ` · Payer ${h.payer}` : ""}
                      </span>
                      <span className="block text-xs text-slate-500">
                        {[h.bl_number ? `BL ${h.bl_number}` : null, h.containers, h.description, h.job_location].filter(Boolean).join(" · ")}
                      </span>
                    </button>
                  </li>
                ))}
                {!hits.length && (
                  <li className="p-2 text-xs text-slate-500">{searching ? "Searching…" : owner && !allOwners ? `No open Job File for ${clientName(owner)}.` : "No open Job File matches."}</li>
                )}
              </ul>
            )}
            {!hits && searching && <p className="mt-2 text-xs text-slate-500">Searching…</p>}
            {payers.size > 1 && filterOwner && <p className="mt-1 text-xs text-slate-600">{clientName(filterOwner)}&apos;s files have different payers: check the payer.</p>}
            {searchError && <p className="mt-1 text-xs text-red-700">{searchError}</p>}
          </div>
        )}
        {problem && (
          <p role="alert" className="mt-2 text-sm text-red-700">
            {problem}
          </p>
        )}
        {(showSearch || open) && (
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" aria-pressed={d.job_file_state === "none_yet"} className="btn-secondary min-h-9 py-1 text-xs" onClick={() => chooseState("none_yet")}>
              No Job File yet
            </button>
            <button type="button" aria-pressed={d.job_file_state === "not_sure"} className="btn-secondary min-h-9 py-1 text-xs" onClick={() => chooseState("not_sure")}>
              Not sure which file
            </button>
            {fileChosen && (
              <button type="button" className="btn-secondary min-h-9 py-1 text-xs text-red-700" onClick={() => { setOpen(false); setDetails({ job_file: null, file_info: null }); }}>
                Remove Job File
              </button>
            )}
            {open && (
              <button type="button" className="min-h-9 px-2 text-xs text-slate-600" onClick={() => setOpen(false)}>
                Close
              </button>
            )}
          </div>
        )}
      </div>

      {master.sites && master.sites.length > 0 && (
        <div>
          <Combobox
            label="Exact site(s) at the destination"
            options={siteOptions}
            value={null}
            placeholder={owner ? "Owner's sites first…" : "e.g. Mavuno gate"}
            onChange={(id) => id && setDetails({ site_ids: [...d.site_ids, Number(id)] })}
          />
          {d.site_ids.length > 0 && (
            <ul className="mt-2 flex flex-wrap gap-2" aria-label="Chosen sites">
              {d.site_ids.map((s) => (
                <li key={s} className="flex items-center gap-1 rounded-full bg-brand-50 py-1 pr-1 pl-3 text-sm text-brand-900">
                  {siteName(s)}
                  <button
                    type="button"
                    className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-brand-100"
                    aria-label={`Remove ${siteName(s)}`}
                    onClick={() => setDetails({ site_ids: d.site_ids.filter((x) => x !== s) })}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
