// A spreadsheet may run a cell that starts like this as a formula (full-width signs included).
const FORMULA_START = /^[=+\-@\t\r\n＝＋－＠]/;

/**
 * One CSV cell. Numbers stay numbers and nothing stays empty; everything else is quoted text, marked
 * with an apostrophe when a spreadsheet would otherwise read it as a formula.
 */
export function toCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return String(value);
  const text = String(value);
  return `"${FORMULA_START.test(text) ? "'" : ""}${text.replaceAll('"', '""')}"`;
}
