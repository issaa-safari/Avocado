// Every time and distance limit used by Job Control, in one place. Change them here only.
export const JOB_CONTROL = {
  /** A job has started once the truck has driven this far since leaving the yard. */
  startKm: 50,
  /** ...or stopped this long outside known sites. */
  stopMinutes: 30,
  /** Site types that count as "known sites" for the stop rule. */
  knownSiteTypes: ["customer", "loading", "yard", "border"] as readonly string[],
  /** Geofences that never count as known sites for the stop rule (too big to mean anything). */
  notKnownSites: ["Nairobi"] as readonly string[],
  /** Arriving at one of these site types starts a job (any distance from the yard). */
  startSiteTypes: ["customer", "loading", "border"] as readonly string[],
  /** A job started before this hour (Nairobi) belongs to the previous day's allocation. */
  nightGraceHour: 6,

  /** "No job file": red from this hour on the day the job started... */
  noFileRedHour: 18,
  /** ...or, when the job started at or after noFileRedHour, from this hour the next day. */
  noFileRedNextDayHour: 9,

  /** "Job file, no truck": an active file with no truck on it for this long. */
  fileNoTruckHours: 24,
  /** An open file is active if created, or delivered to, within this many days. */
  activeFileDays: 30,

  /** "No delivery note": due by the end of this many days after the customer was reached. */
  noteDueDays: 1,
  /** A delivery note may be dated this many days before the job started and still match it. */
  noteEarlyDays: 1,

  /** "Delivered, not invoiced": a note not fully billed this many days after its date. */
  unbilledAfterDays: 3,
  /** Notes from this date are grouped by Job File; older unbilled ones are listed separately. */
  unbilledFrom: "2026-12-01",

  /** "Truck not used": no allocation and under this many km all day. */
  parkedMaxKm: 2,
  /** How far back jobs are worked out (days). */
  lookbackDays: 10,
  /** Jobs shown on the page: started within this many days. */
  showDays: 7,
  /** Test allocations (base, date) that don't count as the day a base started using allocations. */
  testAllocations: [
    { base: "mombasa", date: "2026-12-06" },
    { base: "nairobi", date: "2026-12-09" },
  ] as readonly { base: string; date: string }[],
} as const;

export type JobControlSettings = typeof JOB_CONTROL;
