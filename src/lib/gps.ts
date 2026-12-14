import { TIME_ZONE } from "./dates";

/** What GPS knows about one truck on one day (gps_daily + gps_last_position). */
export type GpsInfo = {
  km: number | null;
  /** last position: only for today */
  at?: string | null;
  place?: string | null;
  speed?: number | null;
  lat?: number | null;
  lon?: number | null;
};

export const ALLOCATED_MIN_KM = 2;
export const UNALLOCATED_MAX_KM = 20;
export const SILENT_HOURS = 6;
export const SPEED_LIMIT = 80;
export const SPEED_SERIOUS = 100;
export const LONG_STOP_HOURS = 2;
export const LONG_VISIT_HOURS = 8;

const TIME = new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit", hour12: false });
const DAY = new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, day: "2-digit", month: "2-digit" });

/** 14:50 today, else 13/12 14:50 */
export function shortTime(ts: string, now = new Date()): string {
  const d = new Date(ts);
  const sameDay = DAY.format(d) === DAY.format(now) && Math.abs(now.getTime() - d.getTime()) < 86400000;
  return sameDay ? TIME.format(d) : `${DAY.format(d)} ${TIME.format(d)}`;
}

/** Hour of the day in Nairobi (0-23). */
export function nairobiHour(now = new Date()): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, hour: "2-digit", hour12: false }).format(now)) % 24;
}

export const hoursText = (h: number) => `${(Math.round(h * 10) / 10).toFixed(1)} h`;
export const kmText = (km: number) => `${km >= 100 ? Math.round(km) : Math.round(km * 10) / 10} km`;

/** "23 km today · Moi Avenue, Mombasa at 14:50" */
export function gpsLine(g: GpsInfo | undefined, isToday: boolean, now = new Date()): string | null {
  if (!g) return null;
  const parts: string[] = [];
  if (g.km != null) parts.push(`${kmText(g.km)}${isToday ? " today" : ""}`);
  if (isToday && g.at) {
    const where = g.place ? g.place.split(",").slice(0, 2).join(",") : "last position";
    parts.push(`${(g.speed ?? 0) > 5 ? `moving ${g.speed} km/h near ${where}` : where} at ${shortTime(g.at, now)}`);
  }
  return parts.length ? parts.join(" · ") : null;
}

export type TruckRef = { id: string; plate: string; base_id: string | null; gps: boolean };

/**
 * Allocation checks for one base and day:
 * - allocated but under 2 km (today: only from 12:00)
 * - moved over 20 km with no allocation anywhere that day (trucks of this base)
 */
export function allocationFlags(opts: {
  date: string;
  today: string;
  hour: number;
  base: string;
  trucks: TruckRef[];
  allocatedHere: Set<string>;
  allocatedAnywhere: Set<string>;
  km: Map<string, number>;
}): { idle: { plate: string; km: number }[]; unallocated: { plate: string; km: number }[] } {
  const { date, today, hour, base, trucks, allocatedHere, allocatedAnywhere, km } = opts;
  if (date > today) return { idle: [], unallocated: [] };
  const checkIdle = date < today || hour >= 12;
  const idle = checkIdle
    ? trucks
        .filter((t) => t.gps && allocatedHere.has(t.id) && km.has(t.id) && km.get(t.id)! < ALLOCATED_MIN_KM)
        .map((t) => ({ plate: t.plate, km: km.get(t.id)! }))
    : [];
  const unallocated = trucks
    .filter((t) => t.base_id === base && !allocatedAnywhere.has(t.id) && (km.get(t.id) ?? 0) > UNALLOCATED_MAX_KM)
    .map((t) => ({ plate: t.plate, km: km.get(t.id)! }))
    .sort((a, b) => b.km - a.km);
  return { idle: idle.sort((a, b) => a.plate.localeCompare(b.plate)), unallocated };
}

/** "KDX565S at Roofings: 7.5 h, 4.5 h over" */
export function waitingText(v: { plate: string; site: string; hours: number; over: number; ongoing?: boolean }): string {
  return `${v.plate} at ${siteName(v.site)}: ${hoursText(v.hours)}${v.ongoing ? " so far" : ""}, ${hoursText(v.over)} over`;
}

/** "CUST - APEX Coil" → "APEX Coil"; "ROOFINGS ROLLING MILLS, UG" → "Roofings Rolling Mills" */
export function siteName(name: string): string {
  const s = name.replace(/^\s*(cust|cyst|icd|border|stop)\s*-?\s*/i, "").replace(/,\s*UG$/i, "").trim() || name;
  // shout-case words of 5+ letters read better in title case (acronyms like EPZA, NFT stay)
  return s === s.toUpperCase() ? s.replace(/\b[A-Z]{5,}\b/g, (w) => w[0] + w.slice(1).toLowerCase()) : s;
}

export const mapLink = (lat: number, lon: number) => `https://www.google.com/maps?q=${lat},${lon}`;

export type GpsVisit = { site: string; type: string; arrived_at: string; left_at: string; ongoing: boolean };

/** When a shift runs, in UTC ISO (Nairobi is UTC+3): 1st 06:00-15:00, 2nd 15:30-23:00, 3rd 23:00-05:30, Day all day. */
export function shiftWindow(date: string, shift: string): { from: string; to: string } {
  const at = (days: number, hm: string) => {
    const [h, m] = hm.split(":").map(Number);
    return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000 + (h * 60 + m - 180) * 60000).toISOString();
  };
  switch (shift) {
    case "1st":
      return { from: at(0, "06:00"), to: at(0, "15:00") };
    case "2nd":
      return { from: at(0, "15:30"), to: at(0, "23:00") };
    case "3rd":
      return { from: at(0, "23:00"), to: at(1, "05:30") };
    default:
      return { from: at(0, "00:00"), to: at(1, "00:00") };
  }
}

/** "Port Terminal 06:10–09:40 · NFT YARD from 10:05" */
export function visitsText(visits: GpsVisit[], now = new Date()): string {
  return visits
    .map((v) =>
      v.ongoing ? `${siteName(v.site)} from ${shortTime(v.arrived_at, now)}` : `${siteName(v.site)} ${shortTime(v.arrived_at, now)}–${shortTime(v.left_at, now)}`,
    )
    .join(" · ");
}

/** For a trip on the road: the last site GPS saw the truck arrive at (customer, loading or yard), if any. */
export function arrivalSuggestion(visits: GpsVisit[]): GpsVisit | null {
  const useful = visits.filter((v) => v.type !== "border");
  return useful.length ? useful.reduce((a, b) => (b.arrived_at > a.arrived_at ? b : a)) : null;
}
