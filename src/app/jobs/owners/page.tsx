import type { Metadata } from "next";
import Link from "next/link";
import { AppHeader } from "@/components/app-header";
import { requirePerm } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { OwnerList, type FileOwnerRow } from "./owner-list";

export const metadata: Metadata = { title: "Cargo owner of Job Files" };

const SHOW = [
  ["check", "To check"],
  ["not_known", "Owner not known"],
  ["set_by_staff", "Set by staff"],
  ["all", "All"],
] as const;
type Show = (typeof SHOW)[number][0];

/** Stage 3A: one cargo owner per Job File. Job control only (it shows payers). */
export default async function FileOwnersPage({ searchParams }: PageProps<"/jobs/owners">) {
  const profile = await requirePerm("job_control");
  const sp = await searchParams;
  const show: Show = SHOW.some(([k]) => k === sp.show) ? (sp.show as Show) : "check";
  const supabase = await createClient();
  const [list, clients] = await Promise.all([
    supabase.rpc("job_file_owner_list"),
    supabase.from("clients").select("id, name").eq("active", true).is("merged_into_id", null).order("name"),
  ]);
  const rows = (list.data ?? []) as FileOwnerRow[];
  const count = (k: Show) => (k === "all" ? rows.length : rows.filter((r) => r.state === k).length);
  const shown = show === "all" ? rows : rows.filter((r) => r.state === show);

  return (
    <>
      <AppHeader profile={profile} />
      <main className="mx-auto w-full max-w-4xl flex-1 px-3 pt-4 pb-24 sm:px-4">
        <p className="text-sm">
          <Link href="/jobs" className="text-brand-700 underline">← Job control</Link>
        </p>
        <h1 className="mt-1 text-xl font-bold">Cargo owner of Job Files</h1>
        <p className="mt-1 text-xs text-slate-500">
          Each Job File has one cargo owner: the one job control set; else the <b>customer</b> if it is a client; else the{" "}
          <b>consignee</b>. The customer is always the payer. Spellings are linked under Master data → Ethos names. Open files
          and files on allocations in the last 30 days.
        </p>
        {list.error && <p role="alert" className="mt-3 rounded bg-red-50 px-2 py-1 text-sm text-red-700">{list.error.message}</p>}
        <nav className="mt-3 flex flex-wrap gap-2 text-sm" aria-label="Show">
          {SHOW.map(([k, label]) => (
            <Link
              key={k}
              href={`/jobs/owners?show=${k}`}
              className={`rounded-full px-3 py-1 font-semibold ${k === show ? "bg-brand-700 text-white" : "bg-slate-100 text-slate-700"}`}
            >
              {label} {count(k)}
            </Link>
          ))}
        </nav>
        <OwnerList rows={shown} clients={(clients.data ?? []).map((c) => ({ id: c.id as string, label: c.name as string }))} />
      </main>
    </>
  );
}
