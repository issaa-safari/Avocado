import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getProfile } from "@/lib/auth";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Log in" };

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  if (await getProfile()) redirect("/");
  const { next } = await searchParams;
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center px-4 py-10">
      <div className="mb-8 text-center">
        <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-700 text-2xl font-black text-white">
          AT
        </div>
        <h1 className="text-2xl font-bold">Auto Trucks Ops</h1>
        <p className="text-sm text-slate-500">Allocations & shift reports</p>
      </div>
      <div className="card">
        <LoginForm next={typeof next === "string" ? next : "/"} />
      </div>
    </main>
  );
}
