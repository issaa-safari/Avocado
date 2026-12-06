"use client";
import { useActionState, useState } from "react";
import { login, type LoginState } from "./actions";

export function LoginForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState<LoginState, FormData>(login, {});
  // Phones show a number pad for inputMode="tel", which has no letters or "@": let admins switch.
  const [useEmail, setUseEmail] = useState(false);
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="next" value={next} />
      <div>
        <label htmlFor="identifier" className="label">
          {useEmail ? "Email" : "Phone number"}
        </label>
        <input
          key={useEmail ? "email" : "phone"}
          id="identifier"
          name="identifier"
          className="input"
          type={useEmail ? "email" : "text"}
          inputMode={useEmail ? "email" : "tel"}
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="username"
          placeholder={useEmail ? "name@example.com" : "0712 345 678"}
          defaultValue={state.identifier}
          required
        />
        <button
          type="button"
          className="mt-2 text-sm font-medium text-brand-700 underline"
          onClick={() => setUseEmail((v) => !v)}
        >
          {useEmail ? "Log in with phone number instead" : "Log in with email instead"}
        </button>
      </div>
      <div>
        <label htmlFor="password" className="label">
          Password
        </label>
        <input
          id="password"
          name="password"
          type="password"
          className="input"
          autoComplete="current-password"
          required
        />
      </div>
      {state.error && (
        <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {state.error}
        </p>
      )}
      <button type="submit" className="btn-primary w-full" disabled={pending}>
        {pending ? "Logging in…" : "Log in"}
      </button>
      <p className="text-center text-sm text-slate-500">Forgot your password? Ask the admin to reset it.</p>
    </form>
  );
}
