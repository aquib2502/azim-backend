import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { audit } from "../src/lib/audit.js";
import { prisma } from "../src/lib/prisma.js";
import { createAdmin, resetDb } from "./helpers.js";

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

async function makeProduct() {
  const category = await prisma.category.create({ data: { name: "Caps", shortName: "Caps", slug: "caps" } });
  return prisma.product.create({ data: { title: "Cap", slug: "cap", categoryId: category.id } });
}

async function makeMovement() {
  const user = await createAdmin();
  const product = await makeProduct();
  const variant = await prisma.variant.create({ data: { productId: product.id, sku: "AZ-1" } });
  return prisma.stockMovement.create({
    data: { variantId: variant.id, reason: "opening", quantity: 5, balanceAfter: 5, userId: user.id, requestId: "r1" },
  });
}

describe("stock ledger", () => {
  const appendOnly = /append-only/;

  it("rejects updating a movement", async () => {
    const { id } = await makeMovement();
    await expect(prisma.stockMovement.update({ where: { id }, data: { quantity: 50 } })).rejects.toThrow(appendOnly);
    await expect(prisma.stockMovement.updateMany({ data: { note: "edited" } })).rejects.toThrow(appendOnly);
    expect(await prisma.stockMovement.findUniqueOrThrow({ where: { id } })).toMatchObject({ quantity: 5, note: null });
  });

  it("rejects deleting a movement", async () => {
    const { id } = await makeMovement();
    await expect(prisma.stockMovement.delete({ where: { id } })).rejects.toThrow(appendOnly);
    await expect(prisma.stockMovement.deleteMany()).rejects.toThrow(appendOnly);
    expect(await prisma.stockMovement.count()).toBe(1);
  });

  it("keeps a variant, and its product, that has movements", async () => {
    const { variantId } = await makeMovement();
    await expect(prisma.variant.delete({ where: { id: variantId } })).rejects.toThrow();
    await expect(prisma.product.deleteMany()).rejects.toThrow();
    expect(await prisma.variant.count()).toBe(1);
  });
});

describe("variants", () => {
  it("allows one variant per size and colour, where a missing value also counts", async () => {
    const { id: productId } = await makeProduct();
    const colour = await prisma.colour.create({ data: { name: "White", hex: "#ffffff" } });
    const create = (sku: string, size: string | null, colourId: string | null) =>
      prisma.variant.create({ data: { productId, sku, size, colourId } });

    await create("a", null, null);
    await create("b", "M", null);
    await create("c", null, colour.id);
    await create("d", "M", colour.id);
    for (const [size, colourId] of [
      [null, null],
      ["M", null],
      [null, colour.id],
      ["M", colour.id],
    ] as const) {
      await expect(create("e", size, colourId)).rejects.toMatchObject({ code: "P2002" });
    }
  });

  it("never lets stock go below zero", async () => {
    const { id: productId } = await makeProduct();
    const { id } = await prisma.variant.create({ data: { productId, sku: "AZ-1" } });
    await expect(prisma.variant.update({ where: { id }, data: { stockOnHand: -1 } })).rejects.toThrow(
      /Variant_stockOnHand_check/,
    );
  });
});

describe("audit", () => {
  it("records a system action with no user", async () => {
    await prisma.$transaction((tx) => audit(tx, null, "create", "Category", "c1"));
    expect(await prisma.auditLog.findMany()).toMatchObject([
      { userId: null, action: "create", entity: "Category", entityId: "c1" },
    ]);
  });

  it("is rolled back with the write it describes", async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        await audit(tx, null, "create", "Category", "c1");
        throw new Error("write failed");
      }),
    ).rejects.toThrow("write failed");
    expect(await prisma.auditLog.count()).toBe(0);
  });
});
