// Days are Asia/Kolkata days. India has no daylight saving, so the offset is fixed.
const OFFSET = "+05:30";
const DAY_MS = 24 * 60 * 60 * 1000;

/** The first instant of a YYYY-MM-DD day. */
export const startOfDay = (date: string): Date => new Date(`${date}T00:00:00${OFFSET}`);

/** The first instant after that day; use it as an exclusive upper bound. */
export const endOfDay = (date: string): Date => new Date(startOfDay(date).getTime() + DAY_MS);
