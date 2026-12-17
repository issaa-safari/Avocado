/** Shown next to a truck that has no GPS unit (trucks.wialon_unit_id is empty). */
export function NoGps({ show = true }: { show?: boolean }) {
  if (!show) return null;
  return (
    <span
      className="ml-1.5 inline-block rounded-full bg-slate-200 px-2 py-0.5 align-middle text-xs font-semibold text-slate-700"
      title="This truck isn't linked to a GPS unit in Wialon"
    >
      No GPS
    </span>
  );
}
