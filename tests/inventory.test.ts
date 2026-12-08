import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { deleteProduct, recomputeMinPrice, updateProduct } from "../src/modules/catalog/service.js";
import type { StockInput } from "../src/modules/inventory/schema.js";
import { applyStock, setTracking } from "../src/modules/inventory/service.js";
import { adminAgent, createCategory, makeProduct, productInput, resetDb, variantInput } from "./helpers.js";

const INVENTORY = "/api/v1/admin/inventory";
const LEDGER = "/api/v1/admin/ledger";
const PRODUCTS = "/api/v1/admin/products";

let admin: Awaited<ReturnType<typeof adminAgent>>;
let u: string;

beforeEach(async () => {
  await resetDb();
  admin = await adminAgent();
  u = admin.userId;
});
afterAll(() => prisma.$disconnect());

type Change = Omit<StockInput, "requestId"> & { requestId?: string };
const change = ({ requestId = randomUUID(), ...rest }: Change): StockInput => ({ ...rest, requestId });
const add = (quantity: number, requestId?: string) =>
  change({ mode: "add", quantity, reason: "received", requestId });
const remove = (quantity: number, requestId?: string) =>
  change({ mode: "remove", quantity, reason: "removed", requestId });
const set = (quantity: number, requestId?: string) =>
  change({ mode: "set", quantity, reason: "correction", requestId });

const post = (variantId: string, body: object) => admin.post(`${INVENTORY}/${variantId}/stock`).send(body);

const getVariant = (id: string) => prisma.variant.findUniqueOrThrow({ where: { id } });
const movements = (variantId: string) =>
  prisma.stockMovement.findMany({ where: { variantId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });

/** The ledger explains the stock: every balance is the running sum, and the last one is the stock. */
async function expectExplained(variantId: string): Promise<void> {
  let sum = 0;
  for (const movement of await movements(variantId)) {
    sum += movement.quantity;
    expect(movement.balanceAfter).toBe(sum);
    expect(movement.quantity).not.toBe(0);
  }
  expect((await getVariant(variantId)).stockOnHand).toBe(sum);
}

const trackedProduct = async (overrides: Parameters<typeof makeProduct>[0] = {}) => {
  const product = await makeProduct(overrides);
  await prisma.product.update({ where: { id: product.id }, data: { trackStock: true } });
  return product;
};
/** The id of the only variant of a new tracked product. */
const tracked = async () => (await trackedProduct()).variants[0]!.id;

describe("stock changes", () => {
  it("adds, removes and sets, writing one movement each", async () => {
    const product = await trackedProduct({
      variants: [variantInput({ size: "M", sku: "CAP-M" })],
      title: "Prayer Cap",
    });
    const v = product.variants[0]!.id;
    const { email } = await prisma.adminUser.findUniqueOrThrow({ where: { id: u } });

    const added = await post(v, { ...add(10), note: "  First box  " });
    expect(added.status, added.text).toBe(200);
    expect(added.body).toEqual({
      stockOnHand: 10,
      movement: {
        id: added.body.movement.id,
        variantId: v,
        productTitle: "Prayer Cap",
        variantLabel: "M",
        sku: "CAP-M",
        reason: "received",
        quantity: 10,
        balanceAfter: 10,
        note: "First box",
        userEmail: email,
        createdAt: expect.any(String),
      },
    });
    expect(await movements(v)).toHaveLength(1);

    const removed = await post(v, { ...remove(4), reason: "damaged" });
    expect(removed.body).toMatchObject({ stockOnHand: 6, movement: { quantity: -4, balanceAfter: 6, note: null } });

    const corrected = await post(v, set(12));
    expect(corrected.body).toMatchObject({ stockOnHand: 12, movement: { quantity: 6, balanceAfter: 12 } });
    await expectExplained(v);

    const audited = await prisma.auditLog.count({ where: { entity: "Variant", entityId: v, userId: u } });
    expect(audited).toBe(3);
  });

  it("names a variant by its size and colour", async () => {
    const colour = await prisma.colour.create({ data: { name: "Black", hex: "#000000" } });
    const product = await trackedProduct({
      variants: [
        variantInput({ size: "M", colourId: colour.id }),
        variantInput({ colourId: colour.id }),
        variantInput(),
      ],
    });
    const labels = [];
    for (const { id } of product.variants) labels.push((await applyStock(id, add(1), u)).movement!.variantLabel);
    expect(labels).toEqual(["M / Black", "Black", ""]);
  });

  it("writes nothing when set to the current value", async () => {
    const v = await tracked();
    await applyStock(v, add(5), u);

    const res = await post(v, set(5));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ stockOnHand: 5, movement: null });
    expect(await movements(v)).toHaveLength(1);
  });

  it("sets down to zero", async () => {
    const v = await tracked();
    await applyStock(v, add(5), u);
    expect((await applyStock(v, set(0), u)).stockOnHand).toBe(0);
    await expectExplained(v);
  });

  it("refuses to remove more than is on hand", async () => {
    const v = await tracked();
    await applyStock(v, add(2), u);

    const res = await post(v, remove(3));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("INSUFFICIENT_STOCK");
    expect(await movements(v)).toHaveLength(1);
    await expectExplained(v);
  });

  it.each([
    ["add with a removal reason", { mode: "add", quantity: 1, reason: "damaged" }, "reason"],
    ["remove with received", { mode: "remove", quantity: 1, reason: "received" }, "reason"],
    ["remove with opening", { mode: "remove", quantity: 1, reason: "opening" }, "reason"],
    ["set with removed", { mode: "set", quantity: 1, reason: "removed" }, "reason"],
    ["set with received", { mode: "set", quantity: 1, reason: "received" }, "reason"],
    ["add zero", { mode: "add", quantity: 0, reason: "received" }, "quantity"],
    ["add a fraction", { mode: "add", quantity: 1.5, reason: "received" }, "quantity"],
    ["remove zero", { mode: "remove", quantity: 0, reason: "removed" }, "quantity"],
    ["set a negative", { mode: "set", quantity: -1, reason: "correction" }, "quantity"],
    ["more than 100000", { mode: "add", quantity: 100001, reason: "received" }, "quantity"],
    ["a quantity as text", { mode: "add", quantity: "1", reason: "received" }, "quantity"],
    ["an unknown mode", { mode: "move", quantity: 1, reason: "received" }, "mode"],
    ["a request id that is no uuid", { mode: "add", quantity: 1, reason: "received", requestId: "1" }, "requestId"],
    ["a NUL in the note", { mode: "add", quantity: 1, reason: "received", note: "a\u0000b" }, "note"],
    ["a very long note", { mode: "add", quantity: 1, reason: "received", note: "a".repeat(501) }, "note"],
  ])("rejects %s", async (_name, body, field) => {
    const v = await tracked();
    const res = await post(v, { requestId: randomUUID(), ...body });
    expect(res.status, res.text).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION");
    expect(Object.keys(res.body.error.fields)).toContain(field);
    expect(await movements(v)).toHaveLength(0);
  });

  it.each([
    ["add", "opening"],
    ["add", "correction"],
    ["remove", "correction"],
    ["set", "opening"],
  ] as const)("allows %s with %s", async (mode, reason) => {
    const v = await tracked();
    await applyStock(v, add(2), u);
    expect((await post(v, change({ mode, quantity: 1, reason }))).status).toBe(200);
    await expectExplained(v);
  });

  it("refuses when tracking is off, and answers NOT_FOUND for an unknown variant", async () => {
    const v = (await makeProduct()).variants[0]!.id;
    const res = await post(v, add(1));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("TRACKING_OFF");
    expect(await movements(v)).toHaveLength(0);

    expect((await post("nope", add(1))).status).toBe(404);
  });

  it("needs a session and a CSRF token", async () => {
    const v = await tracked();
    const app = createApp();
    expect((await request(app).get(INVENTORY)).status).toBe(401);
    expect((await request(app).get(LEDGER)).status).toBe(401);
    expect((await request(app).post(`${INVENTORY}/${v}/stock`).send(add(1))).status).toBe(401);
    expect((await post(v, add(1)).set("x-csrf-token", "wrong")).status).toBe(403);
    expect(await movements(v)).toHaveLength(0);
  });
});

describe("repeated requests", () => {
  const conflict = { code: "CONFLICT" };

  it("returns the first result and writes nothing", async () => {
    const v = await tracked();
    const input = add(10);
    const first = await post(v, input);
    await applyStock(v, remove(3), u);

    const again = await post(v, input);
    expect(again.status).toBe(200);
    expect(again.body).toEqual(first.body);
    expect((await getVariant(v)).stockOnHand).toBe(7);
    expect(await movements(v)).toHaveLength(2);
    await expectExplained(v);
  });

  it("still returns it when the change would now be refused", async () => {
    const product = await trackedProduct();
    const v = product.variants[0]!.id;
    await applyStock(v, add(1), u);
    const input = remove(1);
    const first = await applyStock(v, input, u);

    expect(await applyStock(v, input, u)).toEqual(first); // nothing left to remove
    await setTracking(product.id, false, [], u);
    expect(await applyStock(v, input, u)).toEqual(first); // tracking off
  });

  it("treats the request id without regard to case, and a blank note as none", async () => {
    const v = await tracked();
    const input = add(2);
    await post(v, input);
    const again = await post(v, { ...input, requestId: input.requestId.toUpperCase(), note: "  " });
    expect(again.status, again.text).toBe(200);
    expect(await movements(v)).toHaveLength(1);
  });

  it.each([
    ["quantity", { quantity: 3 }],
    ["reason", { reason: "correction" }],
    ["note", { note: "other" }],
    ["mode, even with the same effect", { mode: "set", reason: "opening" }],
  ] as const)("answers CONFLICT for a different %s", async (_name, difference) => {
    const v = await tracked();
    const input = change({ mode: "add", quantity: 2, reason: "opening" });
    await applyStock(v, input, u);

    await expect(applyStock(v, { ...input, ...difference }, u)).rejects.toMatchObject(conflict);
    expect(await movements(v)).toHaveLength(1);
    await expectExplained(v);
  });

  it("answers CONFLICT for a different variant", async () => {
    const [v, other] = [await tracked(), await tracked()];
    const input = add(2);
    await applyStock(v, input, u);

    const res = await post(other, input);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("CONFLICT");
    expect(await movements(other)).toHaveLength(0);
  });

  it("remembers a request that changed nothing, so a late retry cannot apply it", async () => {
    const v = await tracked();
    await applyStock(v, add(5), u);
    const input = set(5);
    const first = await applyStock(v, input, u);
    await applyStock(v, remove(2), u);

    expect(await applyStock(v, input, u)).toEqual(first);
    expect((await getVariant(v)).stockOnHand).toBe(3);
    expect(await movements(v)).toHaveLength(2);
    await expect(applyStock(v, { ...input, quantity: 4 }, u)).rejects.toMatchObject(conflict);
    await expect(applyStock(await tracked(), input, u)).rejects.toMatchObject(conflict);
  });

  it("applies one of two simultaneous copies", async () => {
    const v = await tracked();
    const input = add(4);
    const [first, second] = await Promise.all([applyStock(v, input, u), applyStock(v, input, u)]);
    expect(first).toEqual(second);
    expect(await movements(v)).toHaveLength(1);
    await expectExplained(v);
  });

  it("lets one of two variants have a request id sent for both at once", async () => {
    const [v, other] = [await tracked(), await tracked()];
    const input = add(4);
    const results = await Promise.allSettled([applyStock(v, input, u), applyStock(other, input, u)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")!.reason).toMatchObject(conflict);
    expect(await prisma.stockMovement.count()).toBe(1);
    await expectExplained(v);
    await expectExplained(other);
  });
});

describe("simultaneous changes", () => {
  it("cannot sell the last unit twice", async () => {
    const v = await tracked();
    await applyStock(v, add(1), u);

    const results = await Promise.allSettled([applyStock(v, remove(1), u), applyStock(v, remove(1), u)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")!.reason).toMatchObject({ code: "INSUFFICIENT_STOCK" });
    expect((await getVariant(v)).stockOnHand).toBe(0);
    await expectExplained(v);
  });

  it("keeps the ledger adding up under a burst", async () => {
    const v = await tracked();
    await applyStock(v, add(10), u);
    await Promise.all([add(3), remove(2), set(8), add(1), remove(4)].map((input) => applyStock(v, input, u)));
    await expectExplained(v);
  });
});

/** Waits until this many connections to the test database are waiting for a lock. */
async function waitForBlocked(count: number): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const [row] = await prisma.$queryRaw<{ waiting: number }[]>`
      SELECT count(*)::int AS waiting FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (row!.waiting >= count) return;
    await new Promise((done) => setTimeout(done, 10));
  }
  throw new Error(`Expected ${count} blocked connections`);
}

const outcome = <T>(promise: Promise<T>) => Promise.allSettled([promise]).then(([result]) => result);

/**
 * Runs two writes that overlap for certain. The first is stopped just before it commits, at its
 * audit row; the second then starts and has to wait for it.
 */
async function overlap<A, B>(first: () => Promise<A>, second: () => Promise<B>) {
  let release!: () => void;
  let locked!: () => void;
  const gate = new Promise<void>((done) => (release = done));
  const ready = new Promise<void>((done) => (locked = done));
  const blocker = prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`LOCK TABLE "AuditLog" IN SHARE MODE`;
      locked();
      await gate;
    },
    { timeout: 15_000 },
  );
  await ready;
  try {
    const a = outcome(first());
    await waitForBlocked(1);
    const b = outcome(second());
    await waitForBlocked(2);
    release();
    return [await a, await b] as const;
  } finally {
    release();
    await blocker;
  }
}

const fulfilled = { status: "fulfilled" };
const failed = (code: string) => ({ status: "rejected", reason: { code } });

describe("a stock change overlapping a catalogue write", () => {
  async function setup() {
    const categoryId = (await createCategory()).id;
    const variants = [variantInput({ size: "S", sku: "S-1" }), variantInput({ size: "M", sku: "M-1" })];
    const product = await trackedProduct({ categoryId, variants });
    const [small, medium] = product.variants.map((variant) => variant.id) as [string, string];
    const input = (sizeOfMedium: string | null) =>
      productInput(categoryId, {
        variants: [
          variantInput({ id: small, size: "S", sku: "S-1" }),
          ...(sizeOfMedium === null ? [] : [variantInput({ id: medium, size: sizeOfMedium, sku: "M-1" })]),
        ],
      });
    return { productId: product.id, medium, input };
  }

  it("refuses a relabel when the movement came first", async () => {
    const { productId, medium, input } = await setup();
    const [stock, relabel] = await overlap(
      () => applyStock(medium, add(1), u),
      () => updateProduct(productId, input("L"), u),
    );
    expect(stock).toMatchObject(fulfilled);
    expect(relabel).toMatchObject(failed("IN_USE"));
    expect((await getVariant(medium)).size).toBe("M");
    await expectExplained(medium);
  });

  it("records the movement under the new size when the relabel came first", async () => {
    const { productId, medium, input } = await setup();
    const [relabel, stock] = await overlap(
      () => updateProduct(productId, input("L"), u),
      () => applyStock(medium, add(1), u),
    );
    expect(relabel).toMatchObject(fulfilled);
    expect(stock).toMatchObject({ status: "fulfilled", value: { movement: { variantLabel: "L" } } });
    await expectExplained(medium);
  });

  it("refuses to remove a variant when the movement came first", async () => {
    const { productId, medium, input } = await setup();
    const [stock, removal] = await overlap(
      () => applyStock(medium, add(1), u),
      () => updateProduct(productId, input(null), u),
    );
    expect(stock).toMatchObject(fulfilled);
    expect(removal).toMatchObject(failed("IN_USE"));
    await expectExplained(medium);
  });

  it("answers NOT_FOUND when the variant was removed first", async () => {
    const { productId, medium, input } = await setup();
    const [removal, stock] = await overlap(
      () => updateProduct(productId, input(null), u),
      () => applyStock(medium, add(1), u),
    );
    expect(removal).toMatchObject(fulfilled);
    expect(stock).toMatchObject(failed("NOT_FOUND"));
    expect(await prisma.stockMovement.count()).toBe(0);
  });

  it("refuses to delete a product when the movement came first", async () => {
    const { productId, medium } = await setup();
    const [stock, deletion] = await overlap(
      () => applyStock(medium, add(1), u),
      () => deleteProduct(productId, u),
    );
    expect(stock).toMatchObject(fulfilled);
    expect(deletion).toMatchObject(failed("IN_USE"));
    await expectExplained(medium);
  });

  it("answers NOT_FOUND when the product was deleted first", async () => {
    const { productId, medium } = await setup();
    const [deletion, stock] = await overlap(
      () => deleteProduct(productId, u),
      () => applyStock(medium, add(1), u),
    );
    expect(deletion).toMatchObject(fulfilled);
    expect(stock).toMatchObject(failed("NOT_FOUND"));
    expect(await prisma.stockMovement.count()).toBe(0);
  });

  it("answers TRACKING_OFF when tracking was switched off first", async () => {
    const { productId, medium } = await setup();
    const [off, stock] = await overlap(
      () => setTracking(productId, false, [], u),
      () => applyStock(medium, add(1), u),
    );
    expect(off).toMatchObject(fulfilled);
    expect(stock).toMatchObject(failed("TRACKING_OFF"));
    expect(await prisma.stockMovement.count()).toBe(0);
  });
});

describe("minimum price under concurrency", () => {
  it("is recomputed only after another writer of the product has finished", async () => {
    const product = await makeProduct({ variants: [variantInput({ pricePaise: 5000 })] });
    const id = product.variants[0]!.id;
    let recompute!: Promise<void>;

    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "Product" WHERE id = ${product.id} FOR NO KEY UPDATE`;
        await tx.variant.update({ where: { id }, data: { pricePaise: 700 } });
        recompute = prisma.$transaction((other) => recomputeMinPrice(other, product.id));
        await waitForBlocked(1);
      },
      { timeout: 15_000 },
    );
    await recompute;

    expect((await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).minPricePaise).toBe(700);
  });
});

describe("tracking", () => {
  const url = (id: string) => `${PRODUCTS}/${id}/tracking`;
  const twoSizes = () => makeProduct({ variants: [variantInput({ size: "S" }), variantInput({ size: "M" })] });
  const isTracking = async (id: string) =>
    (await prisma.product.findUniqueOrThrow({ where: { id } })).trackStock;

  it("needs an opening quantity for every variant, once each", async () => {
    const product = await twoSizes();
    const [s, m] = product.variants.map((variant) => variant.id) as [string, string];
    const foreign = (await makeProduct()).variants[0]!.id;
    const opening = (variantId: string) => ({ variantId, quantity: 1 });

    for (const [openings, field] of [
      [[], "openings"],
      [[opening(s)], "openings"],
      [[opening(s), opening(m), opening(foreign)], "openings.2.variantId"],
      [[opening(s), opening(m), opening(s)], "openings.2.variantId"],
      [[opening(s), { variantId: m, quantity: -1 }], "openings.1.quantity"],
      [[opening(s), { variantId: m, quantity: 1.5 }], "openings.1.quantity"],
    ] as const) {
      const res = await admin.put(url(product.id)).send({ enabled: true, openings });
      expect(res.status, res.text).toBe(400);
      expect(Object.keys(res.body.error.fields)).toContain(field);
    }
    expect(await isTracking(product.id)).toBe(false);
    expect(await prisma.stockMovement.count()).toBe(0);
  });

  it("switches on with opening movements, none for a zero", async () => {
    const product = await twoSizes();
    const [s, m] = product.variants.map((variant) => variant.id) as [string, string];

    const res = await admin.put(url(product.id)).send({
      enabled: true,
      openings: [
        { variantId: s, quantity: 7 },
        { variantId: m, quantity: 0 },
      ],
    });
    expect(res.status, res.text).toBe(204);
    expect(await isTracking(product.id)).toBe(true);
    expect(await movements(s)).toMatchObject([{ reason: "opening", quantity: 7, balanceAfter: 7, userId: u }]);
    expect(await movements(m)).toEqual([]);
    await expectExplained(s);
    await expectExplained(m);
    expect(await prisma.auditLog.count({ where: { entity: "Product", entityId: product.id, userId: u } })).toBe(1);
  });

  it("does nothing when asked for the state it is already in", async () => {
    const product = await makeProduct();
    const v = product.variants[0]!.id;
    await setTracking(product.id, false, [], u);
    await setTracking(product.id, true, [{ variantId: v, quantity: 3 }], u);
    await setTracking(product.id, true, [{ variantId: v, quantity: 9 }], u);

    expect((await getVariant(v)).stockOnHand).toBe(3);
    expect(await movements(v)).toHaveLength(1);
    expect(await prisma.auditLog.count({ where: { entity: "Product", entityId: product.id, userId: u } })).toBe(1);
  });

  it("keeps stock when switched off, and explains the difference when switched on again", async () => {
    const product = await makeProduct();
    const v = product.variants[0]!.id;
    await setTracking(product.id, true, [{ variantId: v, quantity: 5 }], u);
    await setTracking(product.id, false, [], u);
    expect(await isTracking(product.id)).toBe(false);
    expect((await getVariant(v)).stockOnHand).toBe(5);

    await setTracking(product.id, true, [{ variantId: v, quantity: 2 }], u);
    expect(await movements(v)).toMatchObject([
      { reason: "opening", quantity: 5 },
      { reason: "opening", quantity: -3, balanceAfter: 2 },
    ]);
    await expectExplained(v);
  });

  it("opens once when switched on twice at the same time", async () => {
    const product = await makeProduct();
    const v = product.variants[0]!.id;
    const on = () => setTracking(product.id, true, [{ variantId: v, quantity: 5 }], u);
    await Promise.all([on(), on()]);
    expect(await movements(v)).toHaveLength(1);
    await expectExplained(v);
  });

  it("answers NOT_FOUND for an unknown product", async () => {
    expect((await admin.put(url("nope")).send({ enabled: false, openings: [] })).status).toBe(404);
  });
});

describe("inventory list", () => {
  type Row = { variantId: string; sku: string };
  const skus = async (query: string) => {
    const res = await admin.get(`${INVENTORY}?${query}`);
    expect(res.status, res.text).toBe(200);
    return res.body.items.map((row: Row) => row.sku);
  };

  async function seed() {
    const caps = await createCategory("Caps");
    const books = await createCategory("Books");
    const cap = await trackedProduct({
      title: "Cap",
      categoryId: caps.id,
      variants: [
        variantInput({ size: "S", sku: "OUT" }),
        variantInput({ size: "M", sku: "LOW" }),
        variantInput({ size: "L", sku: "FINE", salePricePaise: 9000 }),
        variantInput({ size: "XL", sku: "OWN-LOW", lowStockThreshold: 10 }),
        variantInput({ size: "XXL", sku: "OWN-FINE", lowStockThreshold: 0, active: false }),
      ],
    });
    const stock = [0, 3, 4, 10, 1];
    for (const [index, { id }] of cap.variants.entries()) {
      await prisma.variant.update({ where: { id }, data: { stockOnHand: stock[index] } });
    }
    await makeProduct({
      title: "Quran 100%",
      categoryId: books.id,
      active: false,
      variants: [variantInput({ sku: "BOOK" })],
    });
    return { caps, books, cap };
  }

  it("returns the contract's InventoryRow, by product title", async () => {
    const { cap } = await seed();
    const res = await admin.get(INVENTORY);
    expect(res.body).toMatchObject({ page: 1, pageSize: 20, total: 6 });
    expect(res.body.items.map((row: Row) => row.sku)).toEqual(["OUT", "LOW", "FINE", "OWN-LOW", "OWN-FINE", "BOOK"]);
    expect(res.body.items[2]).toEqual({
      variantId: cap.variants[2]!.id,
      productId: cap.id,
      productTitle: "Cap",
      categoryName: "Caps",
      variantLabel: "L",
      sku: "FINE",
      trackStock: true,
      stockOnHand: 4,
      threshold: 3,
      state: "in_stock",
      variantActive: true,
      productActive: true,
      pricePaise: 10000,
      salePricePaise: 9000,
    });
    expect(res.body.items.map((row: { state: string }) => row.state)).toEqual([
      "sold_out",
      "low",
      "in_stock",
      "low",
      "in_stock",
      "untracked",
    ]);
  });

  it("filters by state, with each variant's own threshold or the default", async () => {
    await seed();
    expect(await skus("state=untracked")).toEqual(["BOOK"]);
    expect(await skus("state=sold_out")).toEqual(["OUT"]);
    expect(await skus("state=low")).toEqual(["LOW", "OWN-LOW"]);
    expect(await skus("state=in_stock")).toEqual(["FINE", "OWN-FINE"]);

    await prisma.setting.create({ data: { defaultLowStockThreshold: 5 } });
    expect(await skus("state=low")).toEqual(["LOW", "FINE", "OWN-LOW"]);
    expect(await skus("state=in_stock")).toEqual(["OWN-FINE"]);
  });

  it("filters by text, category and the variant's active flag, and pages", async () => {
    const { books } = await seed();
    expect(await skus("q=quran")).toEqual(["BOOK"]);
    expect(await skus("q=own-")).toEqual(["OWN-LOW", "OWN-FINE"]);
    expect(await skus("q=%25")).toEqual(["BOOK"]); // a literal percent sign
    expect(await skus("q=_")).toEqual([]);
    expect(await skus(`categoryId=${books.id}`)).toEqual(["BOOK"]);
    expect(await skus("active=false")).toEqual(["OWN-FINE"]);
    expect(await skus("active=true&state=low&q=cap")).toEqual(["LOW", "OWN-LOW"]);

    const page = await admin.get(`${INVENTORY}?page=2&pageSize=4`);
    expect(page.body).toMatchObject({ page: 2, pageSize: 4, total: 6 });
    expect(page.body.items).toHaveLength(2);

    expect((await admin.get(`${INVENTORY}?state=gone`)).status).toBe(400);
    expect((await admin.get(`${INVENTORY}?q=a%00b`)).status).toBe(400);
  });
});

describe("inventory edit", () => {
  const patch = (id: string, body: object) => admin.patch(`${INVENTORY}/${id}`).send(body);
  const minPrice = async (id: string) =>
    (await prisma.product.findUniqueOrThrow({ where: { id } })).minPricePaise;

  it("switches a variant off and on, keeping the minimum price right", async () => {
    const product = await trackedProduct({
      variants: [variantInput({ size: "S", pricePaise: 500 }), variantInput({ size: "M", pricePaise: 900 })],
    });
    const v = product.variants[0]!.id;
    await applyStock(v, add(2), u);

    const off = await patch(v, { active: false });
    expect(off.status, off.text).toBe(200);
    expect(off.body).toMatchObject({ variantId: v, variantActive: false, stockOnHand: 2, state: "low" });
    expect(await minPrice(product.id)).toBe(900);

    await patch(v, { active: true });
    expect(await minPrice(product.id)).toBe(500);
    expect(await prisma.auditLog.count({ where: { entity: "Variant", entityId: v, action: "update" } })).toBe(2);
    await expectExplained(v);
  });

  it("sets and clears the threshold, and never touches stock", async () => {
    const v = await tracked();
    await applyStock(v, add(5), u);

    expect((await patch(v, { lowStockThreshold: 8, stockOnHand: 99 })).body).toMatchObject({
      threshold: 8,
      state: "low",
      stockOnHand: 5,
    });
    expect((await patch(v, { lowStockThreshold: null })).body).toMatchObject({ threshold: 3, state: "in_stock" });
    await expectExplained(v);
  });

  it("rejects an empty or invalid change and an unknown variant", async () => {
    const v = await tracked();
    for (const body of [{}, { stockOnHand: 4 }, { active: "no" }, { lowStockThreshold: -1 }]) {
      expect((await patch(v, body)).status).toBe(400);
    }
    expect((await patch("nope", { active: false })).status).toBe(404);
  });
});

describe("ledger", () => {
  const ledger = async (query = "") => {
    const res = await admin.get(`${LEDGER}?${query}`);
    expect(res.status, res.text).toBe(200);
    return res.body;
  };
  const notes = async (query = "") => (await ledger(query)).items.map((row: { note: string }) => row.note);

  const at = (variantId: string, note: string, createdAt: string, reason: "received" | "damaged" = "received") =>
    prisma.stockMovement.create({
      data: {
        variantId,
        note,
        reason,
        quantity: 1,
        balanceAfter: 1,
        userId: u,
        requestId: randomUUID(),
        createdAt: new Date(createdAt),
      },
    });

  it("lists newest first, paged, in the contract's shape", async () => {
    const v = await tracked();
    const first = await applyStock(v, add(2), u);
    const second = await applyStock(v, remove(1), u);
    expect(await ledger()).toEqual({
      items: [second.movement, first.movement],
      page: 1,
      pageSize: 20,
      total: 2,
    });
    expect((await ledger("page=2&pageSize=1")).items).toEqual([first.movement]);
  });

  it("filters by variant, product and reason", async () => {
    const product = await trackedProduct({ variants: [variantInput({ size: "S" }), variantInput({ size: "M" })] });
    const [s, m] = product.variants.map((variant) => variant.id) as [string, string];
    const other = await tracked();
    await at(s, "s", "2026-03-01T10:00:00Z");
    await at(m, "m", "2026-03-02T10:00:00Z", "damaged");
    await at(other, "other", "2026-03-03T10:00:00Z", "damaged");

    expect(await notes(`variantId=${s}`)).toEqual(["s"]);
    expect(await notes(`productId=${product.id}`)).toEqual(["m", "s"]);
    expect(await notes("reason=damaged")).toEqual(["other", "m"]);
    expect(await notes(`productId=${product.id}&reason=damaged`)).toEqual(["m"]);
    expect(await notes(`productId=${product.id}&variantId=${other}`)).toEqual([]);
  });

  it("takes from and to as whole Kolkata days", async () => {
    const v = await tracked();
    await at(v, "9th 23:59", "2026-03-09T23:59:59.999+05:30");
    await at(v, "10th 00:00", "2026-03-10T00:00:00+05:30");
    await at(v, "10th 23:30", "2026-03-10T23:30:00+05:30"); // 18:00 UTC
    await at(v, "11th 00:10", "2026-03-11T00:10:00+05:30"); // still the 10th in UTC

    expect(await notes("from=2026-03-10&to=2026-03-10")).toEqual(["10th 23:30", "10th 00:00"]);
    expect(await notes("from=2026-03-11")).toEqual(["11th 00:10"]);
    expect(await notes("to=2026-03-09")).toEqual(["9th 23:59"]);
  });

  it.each([
    "from=2026-02-30",
    "from=10-03-2026",
    "to=2026-03-10T00:00:00Z",
    "from=0000-01-01",
    "from=2026-03-11&to=2026-03-10",
    "reason=sold",
    "variantId=a%00b",
  ])("rejects %s", async (query) => {
    const res = await admin.get(`${LEDGER}?${query}`);
    expect(res.status, res.text).toBe(400);
  });

  it("accepts the widest range", async () => {
    expect((await ledger("from=1000-01-01&to=9999-12-31")).total).toBe(0);
  });
});
