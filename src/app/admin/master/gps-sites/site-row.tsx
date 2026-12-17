"use client";
import { useActionState } from "react";
import { linkSite } from "./actions";

export function SiteRow(p: { geofence: number; name: string; type: string; clientId: string; clients: { id: string; name: string }[] }) {
  const [state, action, pending] = useActionState(linkSite, {});
  const id = `site-${p.geofence}`;
  return (
    <li className="flex flex-wrap items-end gap-2 border-t border-slate-100 py-2">
      <form action={action} className="flex w-full flex-wrap items-end gap-2">
        <input type="hidden" name="geofence" value={p.geofence} />
        <div className="min-w-48 flex-1">
          <label className="label" htmlFor={id}>
            {p.name} <span className="font-normal text-slate-500">· {p.type}</span>
          </label>
          <select id={id} name="client" className="input py-2" defaultValue={p.clientId}>
            <option value="">Not linked</option>
            {p.clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <button className="btn-secondary min-h-10 py-2" disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </button>
        {state.ok && <span className="text-sm text-green-700">{state.ok}</span>}
        {state.error && (
          <span role="alert" className="text-sm text-red-700">
            {state.error}
          </span>
        )}
      </form>
    </li>
  );
}
