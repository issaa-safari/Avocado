import { describe, expect, it } from "vitest";
import { indexVisits, stopGeofences } from "./stop-visits";
import { gapStops, type GapStop } from "./geofence-gaps";

const T = (hm: string, day = "2026-12-17") => `${day}T${hm}:00+03:00`;
const visits = [
  // KDW381T at Roofings UG (26) 01:13-10:35 on 17/12 (the real case)
  { truck_id: "a", geofence_id: 26, arrived_at: T("01:13"), left_at: T("10:35") },
  // truck b in yard (7) from 22:00 on 16/12 to 02:00 on 17/12 (over midnight)
  { truck_id: "b", geofence_id: 7, arrived_at: T("22:00", "2026-12-16"), left_at: T("02:00") },
  // truck c still at a customer (ongoing; left_at is only the last sync, 2.5 hours before now)
  { truck_id: "c", geofence_id: 40, arrived_at: T("09:00"), left_at: T("09:30"), ongoing: true },
  // truck d: a stale "ongoing" flag from two days ago (it left long since)
  { truck_id: "d", geofence_id: 29, arrived_at: T("00:00", "2026-12-15"), left_at: T("00:05", "2026-12-15"), ongoing: true },
];
const idx = indexVisits(visits, new Date(T("12:00")));

describe("shared rule: a stop at least half inside a visit is in that geofence", () => {
  it("a 2-hour long stop fully inside a visit gets that geofence", () => {
    expect(stopGeofences({ truck_id: "a", started_at: T("01:16"), ended_at: T("08:00") }, idx)).toEqual([26]);
  });
  it("exactly half counts; under half does not", () => {
    expect(stopGeofences({ truck_id: "a", started_at: T("10:05"), ended_at: T("11:05") }, idx)).toEqual([26]);
    expect(stopGeofences({ truck_id: "a", started_at: T("10:06"), ended_at: T("11:06") }, idx)).toEqual([]);
  });
  it("works across midnight", () => {
    expect(stopGeofences({ truck_id: "b", started_at: T("23:30", "2026-12-16"), ended_at: T("01:30") }, idx)).toEqual([7]);
  });
  it("an ongoing visit lasts until now", () => {
    expect(stopGeofences({ truck_id: "c", started_at: T("10:00"), ended_at: T("11:00") }, idx)).toEqual([40]);
  });
  it("keeps the geofences the stop was recorded in; another truck's visit doesn't count", () => {
    expect(stopGeofences({ truck_id: "a", started_at: T("01:16"), ended_at: T("02:00"), geofence_ids: [5] }, idx).sort((x, y) => x - y)).toEqual([5, 26]);
    expect(stopGeofences({ truck_id: "x", started_at: T("01:16"), ended_at: T("08:00") }, idx)).toEqual([]);
  });
  it("a stale ongoing visit (last seen days ago) doesn't swallow later stops", () => {
    expect(stopGeofences({ truck_id: "d", started_at: T("11:00", "2026-12-16"), ended_at: T("13:00", "2026-12-16") }, idx)).toEqual([]);
  });
  it("a truck with no GPS visits keeps what it had", () => {
    expect(stopGeofences({ truck_id: "nogps", started_at: T("01:00"), ended_at: T("02:00"), geofence_ids: [] }, indexVisits([]))).toEqual([]);
  });
  it("a stop still going (ends after now) is measured up to now", () => {
    expect(stopGeofences({ truck_id: "c", started_at: T("11:00"), ended_at: T("18:00") }, idx)).toEqual([40]);
  });
});

describe("Geofence gaps use the shared rule for long stops", () => {
  const stop = (o: Partial<GapStop>): GapStop => ({
    truck_id: "a", plate: "KDW381T", started_at: T("01:16"), ended_at: T("08:00"), minutes: 404, lat: 0.3, lon: 32.6, place: null, geofence_ids: [], ...o,
  });
  it("a long stop inside a known site's visit is not a gap", () => {
    const long = stop({ geofence_ids: stopGeofences(stop({}), idx) });
    expect(gapStops([], [long], new Set([26]))).toHaveLength(0);
  });
  it("a long stop outside every visit is still a gap", () => {
    expect(gapStops([], [stop({ truck_id: "x" })], new Set([26]))).toHaveLength(1);
  });
});
