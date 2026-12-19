"use client";
import { useActionState, type ReactNode } from "react";
import type { SiteState } from "./actions";

/** A small form that runs one server action and shows its answer next to the button. */
export function ActionForm(p: {
  action: (prev: SiteState, form: FormData) => Promise<SiteState>;
  submit: string;
  children?: ReactNode;
  className?: string;
  plain?: boolean;
  testId?: string;
}) {
  const [state, run, pending] = useActionState(p.action, {});
  return (
    <form action={run} className={p.className ?? "flex flex-wrap items-end gap-2"} data-testid={p.testId}>
      {p.children}
      <button className={`${p.plain ? "btn-secondary" : "btn-primary"} min-h-10 py-2`} disabled={pending}>
        {pending ? "Saving…" : p.submit}
      </button>
      {state.ok && <span className="text-sm text-green-700">{state.ok}</span>}
      {state.error && (
        <span role="alert" className="text-sm text-red-700">
          {state.error}
        </span>
      )}
    </form>
  );
}
