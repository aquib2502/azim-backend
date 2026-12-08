import { describe, expect, it } from "vitest";
import { stockStatus } from "../src/modules/inventory/stock-status.js";

describe("stockStatus", () => {
  it("says nothing about stock that is not tracked", () => {
    expect(stockStatus(false, 0, 3)).toEqual({ state: "untracked", remaining: null });
    expect(stockStatus(false, 50, 3)).toEqual({ state: "untracked", remaining: null });
  });

  it("is sold out at zero", () => {
    expect(stockStatus(true, 0, 3)).toEqual({ state: "sold_out", remaining: null });
    expect(stockStatus(true, 0, 0)).toEqual({ state: "sold_out", remaining: null });
  });

  it("is low from one up to the threshold, and only then gives the number", () => {
    expect(stockStatus(true, 1, 3)).toEqual({ state: "low", remaining: 1 });
    expect(stockStatus(true, 3, 3)).toEqual({ state: "low", remaining: 3 });
  });

  it("is in stock above the threshold", () => {
    expect(stockStatus(true, 4, 3)).toEqual({ state: "in_stock", remaining: null });
    expect(stockStatus(true, 1, 0)).toEqual({ state: "in_stock", remaining: null });
  });
});
