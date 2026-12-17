// Per-user permissions (the database checks the same: app.has_perm, app.base_ok).
// Shared by the server, the Users screen and the tests. No server-only imports here.

export const PERMISSIONS = [
  "allocation.view",
  "allocation.edit",
  "shift.enter",
  "shift.close",
  "shift.reopen",
  "reports",
  "dashboard",
  "history",
  "master_data",
  "users",
  "any_date",
  "job_control",
  "tracking",
] as const;
export type Permission = (typeof PERMISSIONS)[number];
export const isPermission = (p: unknown): p is Permission => typeof p === "string" && (PERMISSIONS as readonly string[]).includes(p);

/** The tick boxes on the Users screen, in groups. */
export const PERMISSION_GROUPS: { title: string; items: { key: Permission; label: string; help?: string }[] }[] = [
  {
    title: "Allocation",
    items: [
      { key: "allocation.view", label: "View allocations" },
      { key: "allocation.edit", label: "Enter and change allocations", help: "Also adds trucks to a job from the shift report" },
    ],
  },
  {
    title: "Shift report",
    items: [
      { key: "shift.enter", label: "Enter trips" },
      { key: "shift.close", label: "Close the shift" },
      { key: "shift.reopen", label: "Reopen a closed shift" },
    ],
  },
  {
    title: "Other screens",
    items: [
      { key: "reports", label: "Reports: make PDFs and share" },
      { key: "dashboard", label: "Dashboard" },
      { key: "history", label: "History and downloads" },
      { key: "master_data", label: "Master data: check and merge trucks, drivers, places…" },
      { key: "users", label: "Users: add people and set their permissions" },
    ],
  },
  {
    title: "Job control",
    items: [
      {
        key: "job_control",
        label: "Job control: Job File flags, Ethos lists",
        help: "Only someone who has Job control can give it or take it away. Not part of any preset.",
      },
    ],
  },
  {
    title: "Tracking",
    items: [
      {
        key: "tracking",
        label: "Tracking workspace",
        help: "View fleet GPS freshness, customer waiting-time exceptions and trucks inactive for over 28 hours.",
      },
    ],
  },
  {
    title: "Dates",
    items: [
      {
        key: "any_date",
        label: "Any date",
        help: "Without it, people work on yesterday to tomorrow and see from yesterday on (Dashboard and History see any date)",
      },
    ],
  },
];

export const PERMISSION_LABEL: Record<Permission, string> = Object.fromEntries(
  PERMISSION_GROUPS.flatMap((g) => g.items.map((i) => [i.key, i.label])),
) as Record<Permission, string>;

/** The old roles, kept as quick presets (same as app.role_preset). */
export const PRESETS = {
  admin: { label: "Admin", permissions: PERMISSIONS.filter((p) => p !== "job_control"), allBases: true },
  manager: { label: "Manager", permissions: ["allocation.view", "reports", "dashboard", "history"], allBases: true },
  dispatcher: {
    label: "Dispatcher",
    permissions: ["allocation.view", "allocation.edit", "shift.enter", "shift.close", "shift.reopen", "reports"],
    allBases: false,
  },
  clerk: { label: "Shift clerk", permissions: ["shift.enter", "shift.close", "reports"], allBases: false },
} satisfies Record<string, { label: string; permissions: Permission[]; allBases: boolean }>;
export type Preset = keyof typeof PRESETS;
export const isPreset = (p: unknown): p is Preset => typeof p === "string" && p in PRESETS;

/** The preset these permissions match exactly, or null (custom). */
export function matchingPreset(permissions: readonly string[], allBases: boolean): Preset | null {
  // Job control is separate; tracking is optional for existing users and does not change their preset.
  const have = permissions.filter((p) => p !== "job_control" && p !== "tracking").sort().join(",");
  for (const [k, v] of Object.entries(PRESETS)) {
    if (v.permissions.filter((p) => p !== "tracking").sort().join(",") === have && (v.allBases === allBases || !v.allBases)) return k as Preset;
  }
  return null;
}

export type Access = { permissions: readonly string[]; bases: readonly string[]; all_bases: boolean };

export const can = (a: Access, ...perms: Permission[]) => perms.some((p) => a.permissions.includes(p));

/** The bases (of `all`) this person works on, in the given order. */
export function myBases<T extends { id: string }>(a: Access, all: readonly T[]): T[] {
  return a.all_bases ? [...all] : all.filter((b) => a.bases.includes(b.id));
}

/** "Allocation, shift report, reports · Mombasa" style summary for the users list. */
export function accessSummary(a: Access, baseName: (id: string) => string): string {
  const preset = matchingPreset(a.permissions, a.all_bases);
  const what = preset ? PRESETS[preset].label : `${a.permissions.length} permission${a.permissions.length === 1 ? "" : "s"}`;
  const where = a.all_bases ? "All bases" : a.bases.map(baseName).join(", ") || "no base";
  return `${what} · ${where}`;
}

/**
 * Job control can only be given or taken away by someone who has it (the database checks the same).
 * For an editor without it, the person's current Job control stays as it is.
 */
export function keepJobControl(requested: readonly Permission[], current: readonly string[], editorHasIt: boolean): Permission[] {
  if (editorHasIt) return [...requested];
  const rest = requested.filter((p) => p !== "job_control");
  return current.includes("job_control") ? [...rest, "job_control"] : rest;
}
