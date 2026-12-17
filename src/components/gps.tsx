import { gpsLine, kmText, mapLink, type GpsInfo } from "@/lib/gps";

/** One line under a truck: km that day and, today, where it was last seen. */
export function GpsLine({ info, isToday }: { info?: GpsInfo; isToday: boolean }) {
  const text = gpsLine(info, isToday);
  if (!text) return null;
  const link = isToday && info?.lat != null && info?.lon != null ? mapLink(info.lat, info.lon) : null;
  return (
    <p className="mt-0.5 text-xs text-slate-500" data-testid="gps-line">
      📍{" "}
      {link ? (
        <a href={link} target="_blank" rel="noreferrer" className="underline decoration-slate-300 underline-offset-2">
          {text}
        </a>
      ) : (
        text
      )}
    </p>
  );
}

export type AllocationGpsFlags = {
  idle: { plate: string; km: number }[];
  unallocated: { plate: string; km: number }[];
  /** last GPS sync, for "GPS updated 14:05" */
  updatedAt: string | null;
};

/** GPS checks on the allocation: allocated but not moving; moving with no allocation. */
export function GpsFlagsPanel({ flags, updatedLabel }: { flags: AllocationGpsFlags; updatedLabel: string | null }) {
  const { idle, unallocated } = flags;
  if (!idle.length && !unallocated.length) {
    return updatedLabel ? <p className="mt-2 text-xs text-slate-500">GPS: no warnings · updated {updatedLabel}</p> : null;
  }
  return (
    <section className="mt-3 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950" aria-label="GPS checks">
      {idle.length > 0 && (
        <p>
          <strong>Allocated but not moving (under 2 km):</strong>{" "}
          {idle.map((t) => `${t.plate}\u00a0${kmText(t.km).replace(" ", "\u00a0")}`).join(", ")}
        </p>
      )}
      {unallocated.length > 0 && (
        <p className={idle.length ? "mt-1" : undefined}>
          <strong>Moving with no allocation (over 20 km):</strong>{" "}
          {unallocated.map((t) => `${t.plate}\u00a0${kmText(t.km).replace(" ", "\u00a0")}`).join(", ")}
        </p>
      )}
      {updatedLabel && <p className="mt-1 text-xs text-amber-800">GPS updated {updatedLabel}</p>}
    </section>
  );
}
