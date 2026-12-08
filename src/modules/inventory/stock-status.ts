export const STOCK_STATES = ["untracked", "sold_out", "low", "in_stock"] as const;

export type StockState = (typeof STOCK_STATES)[number];
/** remaining is given only when the state is "low". */
export type StockInfo = { state: StockState; remaining: number | null };

/** The threshold is the variant's own, or else the shop's default. */
export function stockStatus(trackStock: boolean, onHand: number, threshold: number): StockInfo {
  if (!trackStock) return { state: "untracked", remaining: null };
  if (onHand <= 0) return { state: "sold_out", remaining: null };
  if (onHand <= threshold) return { state: "low", remaining: onHand };
  return { state: "in_stock", remaining: null };
}
