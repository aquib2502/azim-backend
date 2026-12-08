// Days are Asia/Kolkata days. India has no daylight saving, so the offset is fixed.
const OFFSET = "+05:30";
const DAY_MS = 24 * 60 * 60 * 1000;

/** The first instant of a YYYY-MM-DD day. */
export const startOfDay = (date: string): Date => new Date(`${date}T00:00:00${OFFSET}`);

/** The first instant after that day; use it as an exclusive upper bound. */
export const endOfDay = (date: string): Date => new Date(startOfDay(date).getTime() + DAY_MS);

const OFFSET_MS = 330 * 60 * 1000;

/** The date and time an instant has in India, as YYYY-MM-DD HH:mm:ss. */
export const localTime = (instant: Date): string =>
  new Date(instant.getTime() + OFFSET_MS).toISOString().slice(0, 19).replace("T", " ");

/** The YYYY-MM-DD day an instant falls on. */
export const dayOf = (instant: Date): string => localTime(instant).slice(0, 10);

/** How many days from and to name, both included. */
export const dayCount = (from: string, to: string): number =>
  (startOfDay(to).getTime() - startOfDay(from).getTime()) / DAY_MS + 1;

/** Every day from from to to, both included. */
export const daysBetween = (from: string, to: string): string[] =>
  Array.from({ length: dayCount(from, to) }, (_, index) =>
    dayOf(new Date(startOfDay(from).getTime() + index * DAY_MS)),
  );
