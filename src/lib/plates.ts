// Plates: normalise ("kdx 566 s" -> KDX566S), check the format, and suggest the
// closest plate already in the fleet (KDX672R -> KDX572R?). Shared by the
// browser and the server.

export function normalizePlate(input: string | null | undefined): string {
  return (input ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** Kenyan truck / prime mover: KDX566S (also older KAA123A). */
export const KE_TRUCK = /^K[A-Z]{2}\d{3}[A-Z]$/;
/** Kenyan trailer: ZJ3202, ZF1234. */
export const KE_TRAILER = /^Z[A-Z]\d{4}$/;

export type PlateKind = "truck" | "trailer";

/** null when the plate looks right; otherwise a short warning (the user may still add it, e.g. a Ugandan truck). */
export function plateWarning(plate: string, kind: PlateKind): string | null {
  if (plate.length < 3) return "Plate is too short.";
  const ok = kind === "truck" ? KE_TRUCK.test(plate) : KE_TRAILER.test(plate);
  if (ok) return null;
  return kind === "truck"
    ? `${plate} doesn't look like a Kenyan truck plate (e.g. KDX566S).`
    : `${plate} doesn't look like a Kenyan trailer plate (e.g. ZJ3202).`;
}

/** Edit distance (insert / delete / substitute = 1, swap of two neighbours = 1). */
export function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const d: number[][] = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[m][n];
}

/** Fleet plates within 2 edits of `plate`, closest first (max 3). Exact matches are not "suggestions". */
export function closestPlates(plate: string, fleet: string[], max = 3): string[] {
  const p = normalizePlate(plate);
  return fleet
    .map((f) => ({ f, d: editDistance(p, f) }))
    .filter((x) => x.d > 0 && x.d <= 2)
    .sort((a, b) => a.d - b.d || a.f.localeCompare(b.f))
    .slice(0, max)
    .map((x) => x.f);
}
