"use client";
import { useActionState } from "react";
import { formatPhone } from "@/lib/phone";
import { createUser, resetPassword, updateUser, type FormState } from "./actions";

export type Base = { id: string; name: string };
export type UserRow = {
  id: string;
  full_name: string;
  phone: string | null;
  email: string | null; // real email only (phone-login addresses are hidden)
  role: string;
  base_id: string | null;
  active: boolean;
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

function UserFields({ bases, user }: { bases: Base[]; user?: UserRow }) {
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
      <div>
        <label className="label">Role</label>
        <select name="role" className="input" defaultValue={user?.role ?? "clerk"}>
          <option value="clerk">Shift clerk</option>
          <option value="dispatcher">Dispatcher</option>
          <option value="manager">Manager</option>
          <option value="admin">Admin</option>
        </select>
      </div>
      <div>
        <label className="label">Base</label>
        <select name="base_id" className="input" defaultValue={user?.base_id ?? ""}>
          <option value="">— none (admin / manager) —</option>
          {bases.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

export function CreateUserForm({ bases }: { bases: Base[] }) {
  const [state, action, pending] = useActionState<FormState, FormData>(createUser, {});
  return (
    <form action={action} className="space-y-3">
      <UserFields bases={bases} />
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

export function EditUserForm({ bases, user }: { bases: Base[]; user: UserRow }) {
  const [state, action, pending] = useActionState<FormState, FormData>(updateUser, {});
  const [pwState, pwAction, pwPending] = useActionState<FormState, FormData>(resetPassword, {});
  return (
    <div className="space-y-4">
      <form action={action} className="space-y-3">
        <input type="hidden" name="id" value={user.id} />
        <UserFields bases={bases} user={user} />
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
