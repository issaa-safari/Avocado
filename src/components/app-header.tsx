import Link from "next/link";
import { logout } from "@/app/actions";
import { accessLabel, type Profile } from "@/lib/auth";
import { can } from "@/lib/permissions";

export function AppHeader({ profile, baseName, wide }: { profile: Profile; baseName?: string | null; wide?: boolean }) {
  return (
    <header className="bg-brand-700 text-white">
      <div className={`mx-auto flex ${wide ? "max-w-6xl" : "max-w-3xl"} items-center justify-between gap-3 px-4 py-3`}>
        <Link href="/" className="font-bold tracking-tight">
          Auto Trucks <span className="text-accent-500">Ops</span>
        </Link>
        <div className="flex items-center gap-3 text-sm">
          {can(profile, "users") && (
            <span className="rounded-full bg-accent-500 px-2 py-0.5 text-xs font-bold text-brand-900 sm:hidden">ADMIN</span>
          )}
          <span className="hidden text-right leading-tight sm:block">
            {profile.full_name}
            <br />
            <span className="text-brand-100">
              {accessLabel(profile)}
              {baseName ? ` · ${baseName}` : ""}
            </span>
          </span>
          <form action={logout}>
            <button className="rounded-md border border-white/40 px-3 py-2 hover:bg-white/10">Log out</button>
          </form>
        </div>
      </div>
    </header>
  );
}
