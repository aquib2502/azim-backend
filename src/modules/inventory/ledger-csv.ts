import { toCsvCell } from "../../lib/csv.js";
import { localTime } from "../../lib/dates.js";
import { ledgerBatches, type LedgerFilters, type StockMovement } from "./service.js";

const COLUMNS: [heading: string, value: (movement: StockMovement) => unknown][] = [
  ["Date (IST)", (m) => localTime(new Date(m.createdAt))],
  ["Product", (m) => m.productTitle],
  ["Variant", (m) => m.variantLabel],
  ["SKU", (m) => m.sku],
  ["Reason", (m) => m.reason],
  ["Quantity", (m) => m.quantity],
  ["Balance after", (m) => m.balanceAfter],
  ["Note", (m) => m.note],
  ["User", (m) => m.userEmail],
];

const line = (values: unknown[]) => `${values.map(toCsvCell).join(",")}\r\n`;

/** The ledger as CSV text, in chunks. The byte order mark makes Excel read it as UTF-8. */
export async function* ledgerCsv(filters: LedgerFilters): AsyncGenerator<string> {
  let header = `\uFEFF${line(COLUMNS.map(([heading]) => heading))}`;
  for await (const movements of ledgerBatches(filters)) {
    yield header + movements.map((movement) => line(COLUMNS.map(([, value]) => value(movement)))).join("");
    header = "";
  }
  if (header) yield header;
}
