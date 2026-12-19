import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import type { MovementReason } from "../src/generated/prisma/enums.js";
import { toCsvCell } from "../src/lib/csv.js";
import { logger } from "../src/lib/logger.js";
import { prisma } from "../src/lib/prisma.js";
import { getAnalytics, getDashboard } from "../src/modules/analytics/service.js";
import { movementSelect } from "../src/modules/inventory/service.js";
import { adminAgent, createAdmin, createCategory, makeProduct, resetDb, variantInput } from "./helpers.js";

const DASHBOARD = "/api/v1/admin/dashboard";
const ANALYTICS = "/api/v1/admin/analytics";
const CSV = "/api/v1/admin/ledger.csv";

let admin: Awaited<ReturnType<typeof adminAgent>>;

beforeEach(async () => {
  await resetDb();
  admin = await adminAgent();
});
afterAll(() => prisma.$disconnect());

type Stocked = Parameters<typeof variantInput>[0] & { onHand?: number };

/** A product, tracked unless told otherwise, whose variants hold the given stock (no ledger rows). */
async function stocked(
  overrides: Parameters<typeof makeProduct>[0] & { trackStock?: boolean },
  variants: Stocked[] = [{}],
) {
  const { trackStock = true, ...rest } = overrides;
  const product = await makeProduct({
    ...rest,
    variants: variants.map((variant, index) => {
      const input = { size: `${index}`, ...variant };
      delete input.onHand;
      return variantInput(input);
    }),
  });
  await prisma.product.update({ where: { id: product.id }, data: { trackStock } });
  for (const [index, { id }] of product.variants.entries()) {
    await prisma.variant.update({ where: { id }, data: { stockOnHand: variants[index]!.onHand ?? 0 } });
  }
  return { id: product.id, variantIds: product.variants.map((variant) => variant.id) };
}

type Entry = { reason?: MovementReason; note?: string | null; userId?: string };

/** A ledger row at a chosen time. */
const moved = (variantId: string, quantity: number, createdAt: string, entry: Entry = {}) =>
  prisma.stockMovement.create({
    data: {
      variantId,
      quantity,
      balanceAfter: Math.max(quantity, 0),
      reason: entry.reason ?? (quantity > 0 ? "received" : "removed"),
      note: entry.note ?? null,
      userId: entry.userId ?? admin.userId,
      requestId: randomUUID(),
      createdAt: new Date(createdAt),
    },
  });

describe("dashboard", () => {
  it("counts an empty shop as zero", async () => {
    const res = await admin.get(DASHBOARD);
    expect(res.status, res.text).toBe(200);
    expect(res.body).toEqual({
      activeProducts: 0,
      activeVariants: 0,
      trackedCount: 0,
      byCategory: [],
      unitsInStock: 0,
      stockValuePaise: 0,
      unpricedUnits: 0,
      low: [],
      soldOut: [],
      lowCount: 0,
      soldOutCount: 0,
      recent: [],
    });
  });

  it("values stock at the effective price and counts unpriced units apart", async () => {
    await stocked({ title: "A" }, [
      { pricePaise: 10000, onHand: 5 },
      { pricePaise: 10000, salePricePaise: 7500, onHand: 4 },
      { pricePaise: null, onHand: 9 },
    ]);
    expect(await getDashboard()).toMatchObject({
      activeProducts: 1,
      activeVariants: 3,
      unitsInStock: 18,
      stockValuePaise: 5 * 10000 + 4 * 7500,
      unpricedUnits: 9,
    });
  });

  it("holds a value too large for a 32-bit integer", async () => {
    await stocked({}, [{ pricePaise: 2_000_000_000, onHand: 100_000 }]);
    expect((await getDashboard()).stockValuePaise).toBe(200_000_000_000_000);
  });

  async function mixedShop() {
    await stocked({ title: "Counted" }, [{ onHand: 2 }, { onHand: 0 }]);
    await stocked({ title: "Untracked", trackStock: false }, [{ onHand: 50 }, { onHand: 0, pricePaise: null }]);
    await stocked({ title: "Inactive product", active: false }, [{ onHand: 50 }, { onHand: 0 }]);
    await stocked({ title: "Inactive variants" }, [
      { onHand: 50, active: false },
      { onHand: 0, active: false },
      { onHand: 1, pricePaise: null, active: false },
    ]);
  }

  it("counts active products and variants, tracked or not", async () => {
    await mixedShop();
    // "Counted" and "Untracked"; a product with no active variant is not counted.
    expect(await getDashboard()).toMatchObject({ activeProducts: 2, activeVariants: 4 });
  });

  it("shows the products of a shop that tracks nothing yet", async () => {
    await stocked({ trackStock: false }, [{}, {}]);
    expect(await getDashboard()).toMatchObject({
      activeProducts: 1,
      activeVariants: 2,
      unitsInStock: 0,
      lowCount: 0,
      soldOutCount: 0,
    });
  });

  it("leaves untracked and inactive items out of every stock figure", async () => {
    await mixedShop();
    const dashboard = await getDashboard();
    expect(dashboard).toMatchObject({
      trackedCount: 2,
      unitsInStock: 2,
      stockValuePaise: 20000,
      unpricedUnits: 0,
      lowCount: 1,
      soldOutCount: 1,
    });
    expect([...dashboard.low, ...dashboard.soldOut].map((row) => row.productTitle)).toEqual(["Counted", "Counted"]);
  });

  it("lists at most ten low and sold-out rows, fewest first, with the full counts", async () => {
    await prisma.setting.create({ data: { defaultLowStockThreshold: 5 } });
    await stocked(
      { title: "Many" },
      [5, 4, 3, 2, 1, 5, 4, 3, 2, 1, 5, 1, 6].map((onHand) => ({ onHand })),
    );
    await stocked(
      { title: "Gone" },
      Array.from({ length: 11 }, () => ({ onHand: 0 })),
    );
    await stocked({ title: "Own" }, [{ onHand: 8, lowStockThreshold: 8 }]);

    const dashboard = await getDashboard();
    expect(dashboard).toMatchObject({ lowCount: 13, soldOutCount: 11 });
    expect(dashboard.low.map((row) => row.stockOnHand)).toEqual([1, 1, 1, 2, 2, 3, 3, 4, 4, 5]);
    expect(dashboard.soldOut).toHaveLength(10);
    expect(dashboard.soldOut[0]).toMatchObject({ productTitle: "Gone", state: "sold_out", threshold: 5 });
  });

  it("gives the ten newest movements, whatever the item is now", async () => {
    const { variantIds } = await stocked({ active: false, trackStock: false });
    for (let day = 1; day <= 12; day++) {
      await moved(variantIds[0]!, day, `2026-03-${String(day).padStart(2, "0")}T10:00:00Z`);
    }
    const { recent } = await getDashboard();
    expect(recent.map((row) => row.quantity)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
    expect(recent[0]).toMatchObject({ productTitle: "Namaz Guide", createdAt: "2026-03-12T10:00:00.000Z" });
  });
});

describe("analytics", () => {
  const analytics = async (from: string, to: string) => {
    const res = await admin.get(`${ANALYTICS}?from=${from}&to=${to}`);
    expect(res.status, res.text).toBe(200);
    return res.body;
  };

  it("has one entry per day, zero days included, bucketed as Kolkata days", async () => {
    const { variantIds } = await stocked({});
    const v = variantIds[0]!;
    await moved(v, 100, "2026-02-27T23:59:59.999+05:30"); // before the range
    await moved(v, 5, "2026-02-28T00:00:00+05:30"); // the 27th in UTC
    await moved(v, -2, "2026-02-28T23:59:59.999+05:30");
    await moved(v, 3, "2026-03-02T00:10:00+05:30"); // the 1st in UTC
    await moved(v, 4, "2026-03-02T12:00:00+05:30");
    await moved(v, -1, "2026-03-02T13:00:00+05:30");
    await moved(v, 100, "2026-03-03T00:00:00+05:30"); // after the range

    expect((await analytics("2026-02-28", "2026-03-02")).daily).toEqual([
      { date: "2026-02-28", added: 5, removed: 2 },
      { date: "2026-03-01", added: 0, removed: 0 },
      { date: "2026-03-02", added: 7, removed: 1 },
    ]);
  });

  it("sums units by reason and by category, over every variant", async () => {
    const caps = await createCategory("Caps");
    const books = await createCategory("Books");
    const cap = (await stocked({ categoryId: caps.id, active: false })).variantIds[0]!;
    const book = (await stocked({ categoryId: books.id, trackStock: false })).variantIds[0]!;
    const off = (await stocked({ categoryId: books.id }, [{ active: false }])).variantIds[0]!;
    const at = "2026-03-10T12:00:00+05:30";
    await moved(cap, 10, at, { reason: "opening" });
    await moved(cap, -3, at, { reason: "correction" });
    await moved(book, 4, at, { reason: "correction" });
    await moved(off, -2, at, { reason: "damaged" });

    const body = await analytics("2026-03-10", "2026-03-10");
    expect(body.daily).toEqual([{ date: "2026-03-10", added: 14, removed: 5 }]);
    expect(body.byReason).toEqual([
      { reason: "opening", units: 10 },
      { reason: "damaged", units: 2 },
      { reason: "correction", units: 7 },
    ]);
    expect(body.byCategory).toEqual([
      { categoryName: "Books", added: 4, removed: 2 },
      { categoryName: "Caps", added: 10, removed: 3 },
    ]);
  });

  it("gives the ten variants with the most units moved, in either direction", async () => {
    const many = await stocked(
      { title: "Cap" },
      Array.from({ length: 11 }, (_, index) => ({ size: `S${index}` })),
    );
    for (const [index, id] of many.variantIds.entries()) {
      await moved(id, index + 1, "2026-03-10T10:00:00Z");
    }
    await moved(many.variantIds[1]!, -20, "2026-03-10T11:00:00Z");
    const plain = await makeProduct({ title: "Book" });
    await moved(plain.variants[0]!.id, 30, "2026-03-10T10:00:00Z");

    const { mostMoved } = await analytics("2026-03-10", "2026-03-10");
    expect(mostMoved).toHaveLength(10);
    expect(mostMoved.slice(0, 3)).toEqual([
      { variantId: plain.variants[0]!.id, label: "Book", units: 30 },
      { variantId: many.variantIds[1], label: "Cap - S1", units: 22 },
      { variantId: many.variantIds[10], label: "Cap - S10", units: 11 },
    ]);
    expect(mostMoved.at(-1)).toMatchObject({ label: "Cap - S3", units: 4 });
  });

  it("lists only tracked, active, in-stock variants without a movement in the range", async () => {
    const still = await stocked({ title: "Still" }, [{ onHand: 2 }, { onHand: 7 }, { onHand: 0 }]);
    const busy = await stocked({ title: "Busy" }, [{ onHand: 5 }]);
    await moved(busy.variantIds[0]!, 5, "2026-03-10T00:00:00+05:30");
    await moved(still.variantIds[0]!, 2, "2026-03-09T23:59:59+05:30"); // outside the range
    await stocked({ title: "Untracked", trackStock: false }, [{ onHand: 9 }]);
    await stocked({ title: "Inactive product", active: false }, [{ onHand: 9 }]);
    await stocked({ title: "Inactive variant" }, [{ onHand: 9, active: false }]);

    expect((await analytics("2026-03-10", "2026-03-11")).notMoved).toEqual([
      { variantId: still.variantIds[1], label: "Still - 1", stockOnHand: 7 },
      { variantId: still.variantIds[0], label: "Still - 0", stockOnHand: 2 },
    ]);
  });

  it("keeps a product's variants in their own order where stock is equal", async () => {
    const { variantIds } = await stocked({}, [{ onHand: 2 }, { onHand: 2 }]);
    await prisma.variant.update({ where: { id: variantIds[0]! }, data: { order: 1 } });
    await prisma.variant.update({ where: { id: variantIds[1]! }, data: { order: 0 } });

    const { notMoved } = await getAnalytics("2026-03-10", "2026-03-10");

    expect(notMoved.map((row) => row.variantId)).toEqual([variantIds[1], variantIds[0]]);
  });

  it("caps notMoved at twenty, most stock first", async () => {
    await stocked(
      {},
      Array.from({ length: 22 }, (_, index) => ({ onHand: index + 1 })),
    );
    const { notMoved } = await getAnalytics("2026-03-10", "2026-03-10");
    expect(notMoved.map((row) => row.stockOnHand)).toEqual(Array.from({ length: 20 }, (_, index) => 22 - index));
  });

  it("allows a range of 366 days", async () => {
    const { daily, byReason, byCategory, mostMoved } = await analytics("2028-01-01", "2028-12-31");
    expect(daily).toHaveLength(366);
    expect(daily[59]).toEqual({ date: "2028-02-29", added: 0, removed: 0 });
    expect(daily.at(-1).date).toBe("2028-12-31");
    expect({ byReason, byCategory, mostMoved }).toEqual({ byReason: [], byCategory: [], mostMoved: [] });
    expect((await analytics("9999-12-31", "9999-12-31")).daily).toHaveLength(1);
  });

  it.each([
    ["", "from"],
    ["from=2026-03-01", "to"],
    ["to=2026-03-01", "from"],
    ["from=2026-03-11&to=2026-03-10", "to"],
    ["from=2026-01-01&to=2027-01-02", "to"], // 367 days
    ["from=1000-01-01&to=9999-12-31", "to"],
    ["from=2026-02-30&to=2026-03-10", "from"],
    ["from=2026-03-01&to=2026-03-10T00:00:00Z", "to"],
  ])("rejects '%s'", async (query, field) => {
    const res = await admin.get(`${ANALYTICS}?${query}`);
    expect(res.status, res.text).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION");
    expect(Object.keys(res.body.error.fields)).toContain(field);
  });
});

describe("toCsvCell", () => {
  it("quotes text and doubles quotes", () => {
    expect(toCsvCell('say "hi"')).toBe('"say ""hi"""');
    expect(toCsvCell("a,b\r\nc")).toBe('"a,b\r\nc"');
    expect(toCsvCell("")).toBe('""');
  });

  it.each(["=1+1", "+1", "-1", "@SUM(A1)", "\tx", "\rx", "\nx", "＝1+1", "＋1", "－1", "＠x"])(
    "marks %j as text",
    (value) => {
      expect(toCsvCell(value)).toBe(`"'${value}"`);
    },
  );

  it("does not escape numbers, and leaves nothing for nothing", () => {
    expect(toCsvCell(-4)).toBe("-4");
    expect(toCsvCell(0)).toBe("0");
    expect(toCsvCell(null)).toBe("");
    expect(toCsvCell(undefined)).toBe("");
  });
});

describe("ledger CSV", () => {
  const HEADER = '"Date (IST)","Product","Variant","SKU","Reason","Quantity","Balance after","Note","User"';

  const download = async (query = "") => {
    const res = await admin.get(`${CSV}?${query}`);
    expect(res.status, res.text).toBe(200);
    return res;
  };
  /** The data lines, without the BOM, the header and the final line break. */
  const lines = async (query = "") => (await download(query)).text.slice(1).split("\r\n").slice(1, -1);

  it("is a UTF-8 download with a BOM and a header, even when empty", async () => {
    const res = await download();
    expect(res.headers["content-type"]).toBe("text/csv; charset=utf-8");
    expect(res.headers["content-disposition"]).toBe("attachment; filename=stock-ledger.csv");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.text).toBe(`\uFEFF${HEADER}\r\n`);
  });

  it("gives every text cell as text, with times in India", async () => {
    const user = await createAdmin("+boss@example.com");
    const { id, variantIds } = await stocked({ title: "=Title" }, [{ size: "@M", sku: "SKU-1" }]);
    await prisma.variant.update({ where: { id: variantIds[0] }, data: { sku: "-SKU" } });
    await moved(variantIds[0]!, -4, "2026-03-10T20:00:05Z", { note: '=HYPERLINK("x")', userId: user.id });
    await moved(variantIds[0]!, 6, "2026-03-09T00:00:00Z", { userId: user.id });

    expect(await lines(`productId=${id}`)).toEqual([
      `"2026-03-11 01:30:05","'=Title","'@M","'-SKU","removed",-4,0,"'=HYPERLINK(""x"")","'+boss@example.com"`,
      `"2026-03-09 05:30:00","'=Title","'@M","'-SKU","received",6,6,,"'+boss@example.com"`,
    ]);
  });

  it("keeps text outside ASCII", async () => {
    const { variantIds } = await stocked({ title: "قرآن ₹" });
    await moved(variantIds[0]!, 1, "2026-03-09T00:00:00Z");
    expect((await lines())[0]).toContain('"قرآن ₹"');
  });

  it("takes the ledger's filters", async () => {
    const one = await stocked({}, [{}, {}]);
    const other = (await stocked({})).variantIds[0]!;
    const [s, m] = one.variantIds as [string, string];
    await moved(s, 1, "2026-03-09T23:59:00+05:30", { note: "s" });
    await moved(m, -1, "2026-03-10T00:00:00+05:30", { note: "m" });
    await moved(other, 1, "2026-03-11T00:00:00+05:30", { note: "other" });
    const notes = async (query: string) => (await lines(query)).map((line) => line.split(",")[7]);

    expect(await notes("")).toEqual(['"other"', '"m"', '"s"']);
    expect(await notes(`variantId=${s}`)).toEqual(['"s"']);
    expect(await notes(`productId=${one.id}`)).toEqual(['"m"', '"s"']);
    expect(await notes("reason=removed")).toEqual(['"m"']);
    expect(await notes("from=2026-03-10&to=2026-03-10")).toEqual(['"m"']);
    expect((await admin.get(`${CSV}?from=2026-03-11&to=2026-03-10`)).status).toBe(400);
    expect((await admin.get(`${CSV}?reason=sold`)).status).toBe(400);
  });

  it("holds every matching row once, whatever the page asked for", async () => {
    const v = (await stocked({})).variantIds[0]!;
    // More than two batches, many at the same instant, so batch edges fall inside a tie.
    await prisma.stockMovement.createMany({
      data: Array.from({ length: 1203 }, (_, index) => ({
        variantId: v,
        reason: "received" as const,
        quantity: index + 1,
        balanceAfter: index + 1,
        userId: admin.userId,
        requestId: randomUUID(),
        createdAt: new Date(Date.UTC(2026, 2, 1, 0, 0, Math.floor(index / 700))),
      })),
    });

    const quantities = (await lines("page=2&pageSize=5")).map((line) => Number(line.split(",")[5]));
    expect(quantities).toHaveLength(1203);
    expect(new Set(quantities).size).toBe(1203);
    // Newest first.
    expect(quantities.slice(0, 503).every((quantity) => quantity > 700)).toBe(true);
  });
});

describe("a ledger export that fails", () => {
  afterEach(() => vi.restoreAllMocks());

  it("answers with an error when nothing has been sent", async () => {
    vi.spyOn(prisma.stockMovement, "findMany").mockRejectedValue(new Error("database gone"));
    const res = await admin.get(CSV);
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe("INTERNAL");
    expect(res.headers["content-disposition"]).toBeUndefined();
  });

  it("cuts the connection part way, so a short file does not look complete", async () => {
    const v = (await stocked({})).variantIds[0]!;
    await moved(v, 1, "2026-03-09T00:00:00Z");
    const row = await prisma.stockMovement.findFirstOrThrow({ select: movementSelect });
    vi.spyOn(prisma.stockMovement, "findMany")
      // A full first batch, in the shape the query selects.
      .mockResolvedValueOnce(Array.from({ length: 500 }, () => row) as never)
      .mockRejectedValue(new Error("database gone"));
    const logged = vi.spyOn(logger, "error");

    await expect(admin.get(CSV)).rejects.toThrow(/aborted|socket hang up|ECONNRESET/);
    await vi.waitFor(() => expect(logged).toHaveBeenCalledOnce());
  });
});

describe("access", () => {
  it("needs a session", async () => {
    const app = createApp();
    for (const url of [DASHBOARD, `${ANALYTICS}?from=2026-03-01&to=2026-03-01`, CSV]) {
      expect((await request(app).get(url)).status).toBe(401);
    }
  });
});
