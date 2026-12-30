/** Runs `run` with the computer in another time zone, then puts the zone back. */
export const inZone = (zone, run) => {
  const own = process.env.TZ;
  process.env.TZ = zone;
  try { return run(); } finally { if (own === undefined) delete process.env.TZ; else process.env.TZ = own; }
};

const clock = (from, to) => Array.from({ length: to - from + 1 }, (_, k) => from + k);
/** Days on which the clocks change, as `[zone, year, month, day, the hours of that day in order]`; the last is an ordinary one. */
export const CLOCK_DAYS = [
  ['America/New_York', 2026, 11, 1, [0, 1, 1, ...clock(2, 23)]],
  ['America/New_York', 2026, 3, 8, [0, 1, ...clock(3, 23)]],
  ['Europe/London', 2026, 10, 25, [0, 1, 1, ...clock(2, 23)]],
  // Half an hour back and forward: one hour is longer, or shorter, and none is missing or twice.
  ['Australia/Lord_Howe', 2026, 4, 5, clock(0, 23)],
  ['Australia/Lord_Howe', 2026, 10, 4, clock(0, 23)],
  // At midnight: the day has no 00:00, or the one before has 23:00 twice.
  ['America/Santiago', 2026, 9, 6, clock(1, 23)],
  ['America/Santiago', 2026, 4, 4, [...clock(0, 23), 23]],
  ['Asia/Shanghai', 2026, 11, 1, clock(0, 23)],
];
