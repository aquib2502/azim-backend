import { randomInt } from "node:crypto";
import { Prisma } from "../../generated/prisma/client.js";
import { audit } from "../../lib/audit.js";
import { AppError } from "../../lib/errors.js";
import { pageArgs, type Paged } from "../../lib/pagination.js";
import { prisma } from "../../lib/prisma.js";
import { freeSlug, slugify } from "../../lib/slug.js";
import { likeLiteral } from "../../lib/strings.js";
import { mediaSelect } from "../media/service.js";
import type {
  CreateCategoryInput,
  CreateColourInput,
  ProductInput,
  ProductQuery,
  ProductUpdate,
  UpdateCategoryInput,
  UpdateColourInput,
} from "./schema.js";

type Tx = Prisma.TransactionClient;

export const colourSelect = { id: true, name: true, hex: true } as const;

/** The order of a product's variants wherever they are listed. */
export const variantOrder: Prisma.VariantOrderByWithRelationInput[] = [
  { order: "asc" },
  { createdAt: "asc" },
  { id: "asc" },
];

export const categorySelect = {
  id: true,
  name: true,
  shortName: true,
  slug: true,
  description: true,
  image: { select: mediaSelect },
  imageDisplay: true,
  order: true,
  active: true,
  sizeGuide: true,
} satisfies Prisma.CategorySelect;

const productSelect = {
  id: true,
  title: true,
  slug: true,
  description: true,
  categoryId: true,
  active: true,
  featured: true,
  trackStock: true,
  version: true,
  tags: true,
  needs: true,
  audiences: true,
  purposes: true,
  images: {
    select: { id: true, media: { select: mediaSelect }, colourId: true, display: true, order: true },
    orderBy: [{ order: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  },
  variants: {
    select: {
      id: true,
      size: true,
      colour: { select: colourSelect },
      sku: true,
      pricePaise: true,
      salePricePaise: true,
      lowStockThreshold: true,
      stockOnHand: true,
      active: true,
      _count: { select: { movements: true } },
    },
    orderBy: variantOrder,
  },
} satisfies Prisma.ProductSelect;

type ProductRow = Prisma.ProductGetPayload<{ select: typeof productSelect }>;

/** The admin's Product: of a variant's movements it says only whether there are any. */
const toProduct = ({ variants, ...product }: ProductRow) => ({
  ...product,
  variants: variants.map(({ _count, ...variant }) => ({ ...variant, hasHistory: _count.movements > 0 })),
});

export type Category = Prisma.CategoryGetPayload<{ select: typeof categorySelect }>;
export type Colour = Prisma.ColourGetPayload<{ select: typeof colourSelect }>;
export type Product = ReturnType<typeof toProduct>;

const prismaCode = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError ? error.code : undefined;

/** A transaction for a catalogue write. Unique violations are left to the error handler (CONFLICT). */
async function write<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    return await prisma.$transaction(work);
  } catch (error) {
    // Both mean someone else deleted a record between our check and our write.
    if (prismaCode(error) === "P2025") throw new AppError("NOT_FOUND", "Record not found");
    if (prismaCode(error) === "P2003") throw new AppError("CONFLICT", "A related record changed. Reload and try again");
    throw error;
  }
}

/** Runs a delete that a foreign key may refuse. */
async function deleteUnlessUsed<T>(deletion: PromiseLike<T>, message: string): Promise<T> {
  try {
    return await deletion;
  } catch (error) {
    if (prismaCode(error) === "P2003") throw new AppError("IN_USE", message);
    throw error;
  }
}

const invalid = (fields: Record<string, string>) => new AppError("VALIDATION", "Invalid input", fields);

// Categories

export function listCategories(): Promise<Category[]> {
  return prisma.category.findMany({ select: categorySelect, orderBy: [{ order: "asc" }, { createdAt: "asc" }] });
}

async function checkImage(tx: Tx, imageId: string | null | undefined): Promise<void> {
  if (imageId && !(await tx.media.count({ where: { id: imageId } }))) throw invalid({ imageId: "Image not found" });
}

const toJson = <T>(value: T | null | undefined) => (value === null ? Prisma.DbNull : value);

export function createCategory(input: CreateCategoryInput, userId: string | null): Promise<Category> {
  return write(async (tx) => {
    await checkImage(tx, input.imageId);

    let { slug, order } = input;
    if (slug === undefined) {
      const base = slugify(input.name) || "category";
      const taken = await tx.category.findMany({ where: { slug: { startsWith: base } }, select: { slug: true } });
      slug = freeSlug(
        base,
        taken.map((row) => row.slug),
      );
    }
    if (order === undefined) {
      const { _max } = await tx.category.aggregate({ _max: { order: true } });
      order = (_max.order ?? -1) + 1;
    }

    const category = await tx.category.create({
      data: { ...input, slug, order, sizeGuide: toJson(input.sizeGuide) },
      select: categorySelect,
    });
    await audit(tx, userId, "create", "Category", category.id);
    return category;
  });
}

export function updateCategory(id: string, input: UpdateCategoryInput, userId: string): Promise<Category> {
  return write(async (tx) => {
    await checkImage(tx, input.imageId);
    const category = await tx.category.update({
      where: { id },
      data: { ...input, sizeGuide: toJson(input.sizeGuide) },
      select: categorySelect,
    });
    await audit(tx, userId, "update", "Category", id);
    return category;
  });
}

/** ids must name every category once, so a stale list cannot leave two in the same place. */
export function orderCategories(ids: string[], userId: string): Promise<void> {
  return write(async (tx) => {
    const existing = new Set((await tx.category.findMany({ select: { id: true } })).map((row) => row.id));
    const sent = new Set(ids);
    if (ids.length !== existing.size || sent.size !== existing.size || !ids.every((id) => existing.has(id))) {
      throw invalid({ ids: "List every category exactly once" });
    }
    for (const [order, id] of ids.entries()) await tx.category.update({ where: { id }, data: { order } });
    await audit(tx, userId, "reorder", "Category", "all");
  });
}

export function deleteCategory(id: string, userId: string): Promise<void> {
  return write(async (tx) => {
    const { count } = await deleteUnlessUsed(
      tx.category.deleteMany({ where: { id } }),
      "This category has products and cannot be deleted",
    );
    if (count === 0) throw new AppError("NOT_FOUND", "Category not found");
    await audit(tx, userId, "delete", "Category", id);
  });
}

// Colours

export function listColours(): Promise<Colour[]> {
  return prisma.colour.findMany({ select: colourSelect, orderBy: { name: "asc" } });
}

export function createColour(input: CreateColourInput, userId: string | null): Promise<Colour> {
  return write(async (tx) => {
    const colour = await tx.colour.create({ data: input, select: colourSelect });
    await audit(tx, userId, "create", "Colour", colour.id);
    return colour;
  });
}

export function updateColour(id: string, input: UpdateColourInput, userId: string): Promise<Colour> {
  return write(async (tx) => {
    const colour = await tx.colour.update({ where: { id }, data: input, select: colourSelect });
    await audit(tx, userId, "update", "Colour", id);
    return colour;
  });
}

/** Images tagged with the colour stay, without it. */
export function deleteColour(id: string, userId: string): Promise<void> {
  return write(async (tx) => {
    const { count } = await deleteUnlessUsed(
      tx.colour.deleteMany({ where: { id } }),
      "This colour is used by a product and cannot be deleted",
    );
    if (count === 0) throw new AppError("NOT_FOUND", "Colour not found");
    await audit(tx, userId, "delete", "Colour", id);
  });
}

// Products

const productNotFound = () => new AppError("NOT_FOUND", "Product not found");

export async function listProducts({ q, categoryId, active, ...page }: ProductQuery): Promise<Paged<Product>> {
  const where: Prisma.ProductWhereInput = { categoryId, active };
  if (q) {
    const match = { contains: likeLiteral(q), mode: "insensitive" } as const;
    where.OR = [{ title: match }, { variants: { some: { sku: match } } }];
  }

  const [items, total] = await prisma.$transaction([
    prisma.product.findMany({
      where,
      select: productSelect,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      ...pageArgs(page),
    }),
    prisma.product.count({ where }),
  ]);
  return { items: items.map(toProduct), page: page.page, pageSize: page.pageSize, total };
}

async function findProduct(db: Tx, id: string): Promise<Product> {
  const product = await db.product.findUnique({ where: { id }, select: productSelect });
  if (!product) throw productNotFound();
  return toProduct(product);
}

export function getProduct(id: string): Promise<Product> {
  return findProduct(prisma, id);
}

type ExistingVariant = { id: string; size: string | null; colourId: string | null; sku: string };

/** Names every id in the input that points at nothing, by its field path. */
async function checkReferences(tx: Tx, input: ProductInput, existing: ExistingVariant[]): Promise<void> {
  const fields: Record<string, string> = {};

  if (!(await tx.category.count({ where: { id: input.categoryId } }))) fields.categoryId = "Category not found";

  const colourIds = [...input.variants, ...input.images].flatMap((row) => row.colourId ?? []);
  const colours = new Set(
    (await tx.colour.findMany({ where: { id: { in: colourIds } }, select: { id: true } })).map((row) => row.id),
  );
  const media = new Set(
    (
      await tx.media.findMany({
        where: { id: { in: input.images.map((image) => image.mediaId) } },
        select: { id: true },
      })
    ).map((row) => row.id),
  );

  // Removed as they are claimed, so an id sent twice fails the second time.
  const unclaimed = new Set(existing.map((variant) => variant.id));
  input.variants.forEach(({ id, colourId }, index) => {
    if (id !== undefined && !unclaimed.delete(id)) {
      fields[`variants.${index}.id`] = "Not a variant of this product, or listed twice";
    }
    if (colourId && !colours.has(colourId)) fields[`variants.${index}.colourId`] = "Colour not found";
  });
  input.images.forEach(({ mediaId, colourId }, index) => {
    if (!media.has(mediaId)) fields[`images.${index}.mediaId`] = "Image not found";
    if (colourId && !colours.has(colourId)) fields[`images.${index}.colourId`] = "Colour not found";
  });

  if (Object.keys(fields).length) throw invalid(fields);
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const newSku = () => `AZ-${Array.from({ length: 6 }, () => BASE32[randomInt(BASE32.length)]).join("")}`;

/** Creation time orders rows listed in the same place, so new ones are stamped a millisecond apart. */
const stamp = (start: number, index: number) => new Date(start + index);

async function writeVariants(
  tx: Tx,
  productId: string,
  variants: ProductInput["variants"],
  existing: ExistingVariant[],
): Promise<void> {
  const kept = new Set(variants.map((variant) => variant.id));
  const removed = existing.filter((variant) => !kept.has(variant.id)).map((variant) => variant.id);
  if (removed.length) {
    // Their cart lines go with them; the stock ledger refuses.
    await deleteUnlessUsed(
      tx.variant.deleteMany({ where: { id: { in: removed } } }),
      "A variant with stock history cannot be removed. Make it inactive instead",
    );
  }

  const before = new Map(existing.map((variant) => [variant.id, variant]));
  const relabelled: string[] = [];
  // Unique indexes are checked row by row, so variants that trade sizes, colours or SKUs step aside first.
  // This placeholder update must keep touching uniquely indexed columns (size, sku): only that makes
  // PostgreSQL lock the row FOR UPDATE, which holds off a new stock movement. The relabel rule below
  // depends on that lock.
  for (const { id, size, colourId, sku } of variants) {
    const old = id === undefined ? undefined : before.get(id);
    if (!old) continue;
    const relabel = old.size !== size || old.colourId !== colourId;
    if (relabel) relabelled.push(old.id);
    if (relabel || (sku !== undefined && old.sku !== sku)) {
      await tx.variant.update({ where: { id }, data: { size: `~${old.id}`, sku: `~${old.id}` } });
    }
  }
  // The ledger names a variant by its size and colour. Checked after the updates above have locked
  // the rows, so no movement can be added in between.
  if (relabelled.length && (await tx.stockMovement.count({ where: { variantId: { in: relabelled } } }))) {
    throw new AppError(
      "IN_USE",
      "A variant with stock history cannot change its size or colour. Deactivate it and add a new variant",
    );
  }

  const start = Date.now();
  for (const [order, { id, sku, ...data }] of variants.entries()) {
    if (id === undefined) {
      await tx.variant.create({
        data: { ...data, order, productId, sku: sku ?? newSku(), createdAt: stamp(start, order) },
      });
    } else {
      await tx.variant.update({ where: { id }, data: { ...data, order, sku: sku ?? before.get(id)!.sku } });
    }
  }
}

async function writeImages(tx: Tx, productId: string, images: ProductInput["images"]): Promise<void> {
  await tx.productImage.deleteMany({ where: { productId } });
  const start = Date.now();
  await tx.productImage.createMany({
    data: images.map((image, index) => ({ ...image, productId, createdAt: stamp(start, index) })),
  });
}

/**
 * Product.minPricePaise: the lowest effective price of an active variant, or null if none has one.
 * Locks the product first, so prices are read only after another writer of the product has finished.
 * A caller that also writes a variant must lock the product before it does (product, then variant).
 */
export async function recomputeMinPrice(tx: Prisma.TransactionClient, productId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM "Product" WHERE id = ${productId} FOR NO KEY UPDATE`;
  const variants = await tx.variant.findMany({
    where: { productId, active: true },
    select: { pricePaise: true, salePricePaise: true },
  });
  const prices = variants.flatMap((variant) => variant.salePricePaise ?? variant.pricePaise ?? []);
  await tx.product.update({
    where: { id: productId },
    data: { minPricePaise: prices.length ? Math.min(...prices) : null },
  });
}

/** Variants, images, minimum price and audit row, after the product row itself is written. */
async function finishProduct(
  tx: Tx,
  productId: string,
  input: ProductInput,
  existing: ExistingVariant[],
  userId: string | null,
  action: "create" | "update",
): Promise<Product> {
  await writeVariants(tx, productId, input.variants, existing);
  await writeImages(tx, productId, input.images);
  await recomputeMinPrice(tx, productId);
  await audit(tx, userId, action, "Product", productId);
  return findProduct(tx, productId);
}

/** The input's columns of the product row; its variants and images are rows of their own. */
const productColumns = (input: ProductInput) => ({
  title: input.title,
  slug: input.slug,
  description: input.description,
  categoryId: input.categoryId,
  active: input.active,
  featured: input.featured,
  tags: input.tags,
  needs: input.needs,
  audiences: input.audiences,
  purposes: input.purposes,
});

/** userId is null for system actions such as seeding. */
export function createProduct(input: ProductInput, userId: string | null): Promise<Product> {
  return write(async (tx) => {
    await checkReferences(tx, input, []);

    let { slug } = input;
    if (slug === undefined) {
      const base = slugify(input.title) || "product";
      const taken = await tx.product.findMany({ where: { slug: { startsWith: base } }, select: { slug: true } });
      slug = freeSlug(
        base,
        taken.map((row) => row.slug),
      );
    }

    const { id } = await tx.product.create({ data: { ...productColumns(input), slug }, select: { id: true } });
    return finishProduct(tx, id, input, [], userId, "create");
  });
}

/**
 * Replaces the product with the input. Without a slug the old one stays, so links keep working.
 * A save made from an older version is refused, or it would undo what was changed since.
 */
export function updateProduct(id: string, input: ProductUpdate, userId: string | null): Promise<Product> {
  return write(async (tx) => {
    // Two saves of one product must not interleave their variants.
    const [locked] = await tx.$queryRaw<{ version: number }[]>`
      SELECT version FROM "Product" WHERE id = ${id} FOR UPDATE`;
    if (!locked) throw productNotFound();
    // Before the references are judged: a stale copy may name variants that are gone by now.
    if (locked.version !== input.version) {
      const message = "This product was changed since you opened it. Reload it and make your change again";
      throw new AppError("CONFLICT", message);
    }

    const existing = await tx.variant.findMany({
      where: { productId: id },
      select: { id: true, size: true, colourId: true, sku: true },
    });
    await checkReferences(tx, input, existing);

    await tx.product.update({ where: { id }, data: { ...productColumns(input), version: { increment: 1 } } });
    return finishProduct(tx, id, input, existing, userId, "update");
  });
}

/** Shows or hides a product, leaving everything else. Asking for what it already is changes nothing. */
export function setProductActive(id: string, active: boolean, userId: string): Promise<Product> {
  return write(async (tx) => {
    const [locked] = await tx.$queryRaw<{ active: boolean }[]>`
      SELECT active FROM "Product" WHERE id = ${id} FOR NO KEY UPDATE`;
    if (!locked) throw productNotFound();
    if (locked.active !== active) {
      await tx.product.update({ where: { id }, data: { active, version: { increment: 1 } } });
      await audit(tx, userId, active ? "activate" : "deactivate", "Product", id);
    }
    return findProduct(tx, id);
  });
}

export function deleteProduct(id: string, userId: string | null): Promise<void> {
  return write(async (tx) => {
    // Variants, images and cart lines cascade; the stock ledger refuses.
    const { count } = await deleteUnlessUsed(
      tx.product.deleteMany({ where: { id } }),
      "This product has stock history and cannot be deleted. Make it inactive instead",
    );
    if (count === 0) throw productNotFound();
    await audit(tx, userId, "delete", "Product", id);
  });
}
