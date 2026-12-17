"use client";
import { useActionState, useState } from "react";
import { PERMISSION_GROUPS, PRESETS, isPreset, matchingPreset, type Permission, type Preset } from "@/lib/permissions";
import { formatPhone } from "@/lib/phone";
import { createUser, resetPassword, updateUser, type FormState } from "./actions";

export type Base = { id: string; name: string };
export type UserRow = {
  id: string;
  full_name: string;
  phone: string | null;
  email: string | null; // real email only (phone-login addresses are hidden)
  base_id: string | null;
  active: boolean;
  permissions: string[];
  bases: string[];
  all_bases: boolean;
};

function Message({ state }: { state: FormState }) {
  if (state.error)
    return (
      <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
        {state.error}
      </p>
    );
  if (state.ok) return <p className="rounded-lg bg-green-50 px-3 py-2 text-sm text-green-800">{state.ok}</p>;
  return null;
}

/** Permissions (tick boxes, with the old roles as quick presets) and bases. */
function Access({ bases, user, jobControl }: { bases: Base[]; user?: UserRow; jobControl: boolean }) {
  const [perms, setPerms] = useState<string[]>(user?.permissions ?? [...PRESETS.clerk.permissions]);
  const [allBases, setAllBases] = useState(user?.all_bases ?? false);
  const [mine, setMine] = useState<string[]>(user?.bases ?? []);
  const preset = matchingPreset(perms, allBases);
  const id = user?.id ?? "new";

  const applyPreset = (p: Preset) => {
    setPerms([...PRESETS[p].permissions]);
    if (PRESETS[p].allBases) setAllBases(true);
  };
  const toggle = (list: string[], v: string, on: boolean) => (on ? [...list.filter((x) => x !== v), v] : list.filter((x) => x !== v));

  return (
    <fieldset className="space-y-3 rounded-lg border border-slate-200 p-3">
      <legend className="px-1 text-sm font-semibold">What they can do</legend>
      <div>
        <label className="label" htmlFor={`${id}-preset`}>
          Start from
        </label>
        <select
          id={`${id}-preset`}
          className="input"
          value={preset ?? ""}
          onChange={(e) => isPreset(e.target.value) && applyPreset(e.target.value)}
        >
          <option value="">Custom</option>
          {(Object.keys(PRESETS) as Preset[]).map((p) => (
            <option key={p} value={p}>
              {PRESETS[p].label}
            </option>
          ))}
        </select>
        <p className="mt-1 text-xs text-slate-500">Choosing one ticks its boxes. Then tick or untick anything.</p>
      </div>

      {PERMISSION_GROUPS.filter((g) => jobControl || !g.items.some((i) => i.key === "job_control")).map((g) => (
        <div key={g.title} role="group" aria-label={g.title}>
          <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">{g.title}</p>
          <ul className="mt-1 space-y-1">
            {g.items.map((i) => (
              <li key={i.key}>
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    name="perm"
                    value={i.key}
                    checked={perms.includes(i.key)}
                    onChange={(e) => setPerms(toggle(perms, i.key, e.target.checked) as Permission[])}
                    className="mt-0.5 h-5 w-5 shrink-0"
                  />
                  <span>
                    {i.label}
                    {i.help && <span className="block text-xs text-slate-500">{i.help}</span>}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      ))}

      <div role="group" aria-label="Bases">
        <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">Bases</p>
        <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
          <li>
            <label className="flex items-center gap-2 text-sm font-medium">
              <input type="checkbox" name="all_bases" checked={allBases} onChange={(e) => setAllBases(e.target.checked)} className="h-5 w-5" />
              All bases
            </label>
          </li>
          {bases.map((b) => (
            <li key={b.id}>
              <label className={`flex items-center gap-2 text-sm ${allBases ? "text-slate-400" : ""}`}>
                <input
                  type="checkbox"
                  name="base"
                  value={b.id}
                  disabled={allBases}
                  checked={allBases || mine.includes(b.id)}
                  onChange={(e) => setMine(toggle(mine, b.id, e.target.checked))}
                  className="h-5 w-5"
                />
                {b.name}
              </label>
            </li>
          ))}
        </ul>
        <p className="mt-1 text-xs text-slate-500">
          They enter work only for these bases. Everyone sees the whole fleet (to spot a truck busy at another base).
        </p>
      </div>
    </fieldset>
  );
}

function UserFields({ bases, user, jobControl }: { bases: Base[]; user?: UserRow; jobControl: boolean }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="sm:col-span-2">
        <label className="label">Full name</label>
        <input name="full_name" className="input" defaultValue={user?.full_name} required />
      </div>
      <div>
        <label className="label">Phone (login)</label>
        <input name="phone" className="input" inputMode="tel" placeholder="0712 345 678" defaultValue={formatPhone(user?.phone)} />
      </div>
      <div>
        <label className="label">Email (optional)</label>
        <input name="email" type="email" className="input" defaultValue={user?.email ?? ""} />
      </div>
      <div className="sm:col-span-2">
        <Access bases={bases} user={user} jobControl={jobControl} />
      </div>
    </div>
  );
}

export function CreateUserForm({ bases, jobControl }: { bases: Base[]; jobControl: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(createUser, {});
  return (
    <form action={action} className="space-y-3">
      <UserFields bases={bases} jobControl={jobControl} />
      <div>
        <label className="label">First password (8+ characters)</label>
        <input name="password" className="input" minLength={8} required autoComplete="new-password" />
      </div>
      <Message state={state} />
      <button className="btn-primary w-full sm:w-auto" disabled={pending}>
        {pending ? "Adding…" : "Add user"}
      </button>
    </form>
  );
}

export function EditUserForm({ bases, user, jobControl }: { bases: Base[]; user: UserRow; jobControl: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(updateUser, {});
  const [pwState, pwAction, pwPending] = useActionState<FormState, FormData>(resetPassword, {});
  return (
    <div className="space-y-4">
      <form action={action} className="space-y-3">
        <input type="hidden" name="id" value={user.id} />
        <UserFields bases={bases} user={user} jobControl={jobControl} />
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="active" defaultChecked={user.active} className="h-5 w-5" />
          Active (untick to block this person from logging in)
        </label>
        <Message state={state} />
        <button className="btn-primary" disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </button>
      </form>
      <form action={pwAction} className="space-y-2 border-t border-slate-200 pt-4">
        <input type="hidden" name="id" value={user.id} />
        <label className="label">Reset password</label>
        <div className="flex gap-2">
          <input name="password" className="input" minLength={8} required placeholder="New password" autoComplete="new-password" />
          <button className="btn-secondary shrink-0" disabled={pwPending}>
            Reset
          </button>
        </div>
        <Message state={pwState} />
      </form>
    </div>
  );
}
