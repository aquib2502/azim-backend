import { readFile } from "node:fs/promises";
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

describe("the migration that adds versions and variant order", () => {
  const file = "prisma/migrations/20261208120000_product_version_variant_order/migration.sql";

  it("numbers existing variants in the order they were created, product by product", async () => {
    const category = await prisma.category.create({ data: { name: "Caps", shortName: "Caps", slug: "caps" } });
    for (const [slug, sizes] of [
      ["one", ["c", "a", "b"]],
      ["two", ["x", "y"]],
    ] as const) {
      const product = await prisma.product.create({ data: { title: slug, slug, categoryId: category.id } });
      for (const [index, size] of sizes.entries()) {
        const createdAt = new Date(Date.UTC(2026, 0, 1, 0, 0, index));
        await prisma.variant.create({ data: { productId: product.id, size, sku: `${slug}-${size}`, createdAt } });
      }
    }
    const statements = (await readFile(file, "utf8"))
      .replace(/^\s*--.*$/gm, "")
      .split(";")
      .filter((statement) => statement.trim());
    const rollback = new Error("rollback");
    let numbered: unknown;
    let versions: unknown;

    // The database already has the columns, so they are taken away first, and all of it undone.
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`ALTER TABLE "Variant" DROP COLUMN "order"`);
        await tx.$executeRawUnsafe(`ALTER TABLE "Product" DROP COLUMN "version"`);
        for (const statement of statements) await tx.$executeRawUnsafe(statement);
        numbered = await tx.$queryRaw`SELECT sku, "order" FROM "Variant" ORDER BY sku`;
        versions = await tx.$queryRaw`SELECT version FROM "Product"`;
        throw rollback;
      }),
    ).rejects.toBe(rollback);

    expect(numbered).toEqual([
      { sku: "one-a", order: 1 },
      { sku: "one-b", order: 2 },
      { sku: "one-c", order: 0 },
      { sku: "two-x", order: 0 },
      { sku: "two-y", order: 1 },
    ]);
    expect(versions).toEqual([{ version: 1 }, { version: 1 }]);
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
