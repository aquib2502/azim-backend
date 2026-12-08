import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "../../generated/prisma/client.js";
import type { MovementReason } from "../../generated/prisma/enums.js";
import { audit } from "../../lib/audit.js";
import { endOfDay, startOfDay } from "../../lib/dates.js";
import { AppError } from "../../lib/errors.js";
import { pageArgs, type Paged } from "../../lib/pagination.js";
import { prisma } from "../../lib/prisma.js";
import { likeLiteral } from "../../lib/strings.js";
import { recomputeMinPrice, variantOrder } from "../catalog/service.js";
import type { InventoryQuery, LedgerQuery, StockInput, TrackingInput, UpdateVariantInput } from "./schema.js";
import { stockStatus, type StockState } from "./stock-status.js";

// Lock order, here and in the catalogue: the product row first, then its variants.

type Tx = Prisma.TransactionClient;

const variantNotFound = () => new AppError("NOT_FOUND", "Variant not found");

export const variantLabel = ({ size, colour }: { size: string | null; colour: { name: string } | null }) =>
  [size, colour?.name].filter(Boolean).join(" / ");

// Movements

export const movementSelect = {
  id: true,
  variantId: true,
  reason: true,
  quantity: true,
  balanceAfter: true,
  note: true,
  createdAt: true,
  user: { select: { email: true } },
  variant: {
    select: { size: true, sku: true, colour: { select: { name: true } }, product: { select: { title: true } } },
  },
} satisfies Prisma.StockMovementSelect;

type MovementRow = Prisma.StockMovementGetPayload<{ select: typeof movementSelect }>;

export type StockMovement = {
  id: string;
  variantId: string;
  productTitle: string;
  variantLabel: string;
  sku: string;
  reason: MovementReason;
  quantity: number;
  balanceAfter: number;
  note: string | null;
  userEmail: string;
  createdAt: string;
};

export const toStockMovement = ({ user, variant, createdAt, ...movement }: MovementRow): StockMovement => ({
  ...movement,
  productTitle: variant.product.title,
  variantLabel: variantLabel(variant),
  sku: variant.sku,
  userEmail: user.email,
  createdAt: createdAt.toISOString(),
});

/** Locks a variant's product, then the variant, and returns what they hold once locked. */
async function lockVariant(tx: Tx, variantId: string, productLock: Prisma.Sql) {
  // A variant never moves to another product, so this may be read before locking.
  const found = await tx.variant.findUnique({ where: { id: variantId }, select: { productId: true } });
  if (!found) throw variantNotFound();
  const { productId } = found;

  const [product] = await tx.$queryRaw<{ trackStock: boolean }[]>`
    SELECT "trackStock" FROM "Product" WHERE id = ${productId} ${productLock}`;
  const [variant] = await tx.$queryRaw<{ stockOnHand: number; active: boolean; lowStockThreshold: number | null }[]>`
    SELECT "stockOnHand", active, "lowStockThreshold" FROM "Variant" WHERE id = ${variantId} FOR UPDATE`;
  // Either may have been deleted while we waited for the lock.
  if (!product || !variant) throw variantNotFound();

  return { productId, trackStock: product.trackStock, ...variant };
}

type Move = {
  variantId: string;
  from: number;
  to: number;
  reason: MovementReason;
  note: string | null;
  requestId: string;
  userId: string;
};

/** The only place stock changes: the variant, its ledger row and the audit row. The variant must be locked. */
async function move(tx: Tx, { variantId, from, to, reason, note, requestId, userId }: Move): Promise<StockMovement> {
  await tx.variant.update({ where: { id: variantId }, data: { stockOnHand: to } });
  // Prisma stamps createdAt at this insert, under the lock (not when the transaction began), so the
  // ledger's order by time is the order the stock changed in.
  const movement = await tx.stockMovement.create({
    data: { variantId, reason, quantity: to - from, balanceAfter: to, note, userId, requestId },
    select: movementSelect,
  });
  await audit(tx, userId, "stock", "Variant", variantId);
  return toStockMovement(movement);
}

export type StockResult = { stockOnHand: number; movement: StockMovement | null };

// Each request leaves an audit row holding a digest of what it asked for. The ledger alone cannot
// tell a repeat from a different request: it has no mode, and no row at all when nothing changed.
const REQUEST = "StockRequest";

const digest = (variantId: string, { mode, quantity, reason }: StockInput, note: string | null) =>
  `stock:${createHash("sha256").update(JSON.stringify([variantId, mode, quantity, reason, note])).digest("hex")}`;

const requestIdReused = () => new AppError("CONFLICT", "This request id was already used for a different change");

/** The result of an earlier request with this id, or null if there was none. */
async function earlierResult(tx: Tx, input: StockInput, asked: string): Promise<StockResult | null> {
  const earlier = await tx.auditLog.findFirst({
    where: { entity: REQUEST, entityId: input.requestId },
    select: { action: true },
  });
  if (!earlier) return null;
  if (earlier.action !== asked) throw requestIdReused();

  const row = await tx.stockMovement.findUnique({ where: { requestId: input.requestId }, select: movementSelect });
  // Only a "set" to the value already there leaves no movement.
  if (!row) return { stockOnHand: input.quantity, movement: null };
  return { stockOnHand: row.balanceAfter, movement: toStockMovement(row) };
}

/** Expects input parsed by stockSchema. A repeated requestId returns the first result and writes nothing. */
export async function applyStock(variantId: string, input: StockInput, userId: string): Promise<StockResult> {
  const { mode, quantity, reason, requestId } = input;
  const note = input.note?.trim() || null;
  const asked = digest(variantId, input, note);

  try {
    return await prisma.$transaction(async (tx) => {
      // A shared product lock: other variants of the product can change meanwhile, the product cannot.
      const variant = await lockVariant(tx, variantId, Prisma.sql`FOR SHARE`);

      // Before any rule below, so a retry gets its answer even if the rules would now refuse it.
      const earlier = await earlierResult(tx, input, asked);
      if (earlier) return earlier;

      if (!variant.trackStock) throw new AppError("TRACKING_OFF", "Stock is not tracked for this product");

      const from = variant.stockOnHand;
      const to = mode === "set" ? quantity : mode === "add" ? from + quantity : from - quantity;
      if (to < 0) throw new AppError("INSUFFICIENT_STOCK", `Only ${from} in stock`);

      const movement =
        to === from ? null : await move(tx, { variantId, from, to, reason, note, requestId, userId });
      await audit(tx, userId, asked, REQUEST, requestId);
      return { stockOnHand: to, movement };
    });
  } catch (error) {
    // The same id, sent for another variant at the same moment.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw requestIdReused();
    throw error;
  }
}

// Tracking

function checkOpenings(variantIds: string[], openings: TrackingInput["openings"]): Map<string, number> {
  const fields: Record<string, string> = {};
  const missing = new Set(variantIds);
  const quantities = new Map<string, number>();

  openings.forEach(({ variantId, quantity }, index) => {
    // Removed as they are claimed, so an id sent twice fails the second time.
    if (!missing.delete(variantId)) {
      fields[`openings.${index}.variantId`] = "Not a variant of this product, or listed twice";
    }
    quantities.set(variantId, quantity);
  });
  if (missing.size) fields.openings = "Give an opening quantity for every variant";

  if (Object.keys(fields).length) throw new AppError("VALIDATION", "Invalid input", fields);
  return quantities;
}

/**
 * Switching on sets every variant to its opening quantity, through the ledger. Switching off keeps
 * the stock. Asking for the state the product is already in changes nothing, so a retry is safe.
 */
export async function setTracking(
  productId: string,
  enabled: boolean,
  openings: TrackingInput["openings"],
  userId: string,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const [product] = await tx.$queryRaw<{ trackStock: boolean }[]>`
      SELECT "trackStock" FROM "Product" WHERE id = ${productId} FOR NO KEY UPDATE`;
    if (!product) throw new AppError("NOT_FOUND", "Product not found");
    if (product.trackStock === enabled) return;

    if (enabled) {
      const variants = await tx.$queryRaw<{ id: string; stockOnHand: number }[]>`
        SELECT id, "stockOnHand" FROM "Variant" WHERE "productId" = ${productId} ORDER BY id FOR UPDATE`;
      const quantities = checkOpenings(
        variants.map((variant) => variant.id),
        openings,
      );
      for (const { id, stockOnHand } of variants) {
        const to = quantities.get(id)!;
        if (to === stockOnHand) continue;
        await move(tx, {
          variantId: id,
          from: stockOnHand,
          to,
          reason: "opening",
          note: null,
          requestId: randomUUID(),
          userId,
        });
      }
    }

    await tx.product.update({ where: { id: productId }, data: { trackStock: enabled, version: { increment: 1 } } });
    await audit(tx, userId, enabled ? "start-tracking" : "stop-tracking", "Product", productId);
  });
}

// Inventory

const DEFAULT_THRESHOLD = 3;

/** The settings row may not exist yet. */
export async function defaultThreshold(db: Tx = prisma): Promise<number> {
  const setting = await db.setting.findUnique({ where: { id: "shop" }, select: { defaultLowStockThreshold: true } });
  return setting?.defaultLowStockThreshold ?? DEFAULT_THRESHOLD;
}

const rowSelect = {
  id: true,
  productId: true,
  size: true,
  colour: { select: { name: true } },
  sku: true,
  stockOnHand: true,
  lowStockThreshold: true,
  active: true,
  pricePaise: true,
  salePricePaise: true,
  product: { select: { title: true, trackStock: true, active: true, category: { select: { name: true } } } },
} satisfies Prisma.VariantSelect;

type VariantRow = Prisma.VariantGetPayload<{ select: typeof rowSelect }>;

export type InventoryRow = {
  variantId: string;
  productId: string;
  productTitle: string;
  categoryName: string;
  variantLabel: string;
  sku: string;
  trackStock: boolean;
  stockOnHand: number;
  threshold: number;
  state: StockState;
  variantActive: boolean;
  productActive: boolean;
  pricePaise: number | null;
  salePricePaise: number | null;
};

function toInventoryRow(row: VariantRow, fallback: number): InventoryRow {
  const threshold = row.lowStockThreshold ?? fallback;
  return {
    variantId: row.id,
    productId: row.productId,
    productTitle: row.product.title,
    categoryName: row.product.category.name,
    variantLabel: variantLabel(row),
    sku: row.sku,
    trackStock: row.product.trackStock,
    stockOnHand: row.stockOnHand,
    threshold,
    state: stockStatus(row.product.trackStock, row.stockOnHand, threshold).state,
    variantActive: row.active,
    productActive: row.product.active,
    pricePaise: row.pricePaise,
    salePricePaise: row.salePricePaise,
  };
}

/** The rows stockStatus would give this state, as a database filter. */
function stateWhere(state: StockState, fallback: number): Prisma.VariantWhereInput {
  if (state === "untracked") return { product: { trackStock: false } };
  const product = { trackStock: true };
  if (state === "sold_out") return { product, stockOnHand: 0 };

  const compare = <T>(threshold: T) => (state === "low" ? { lte: threshold } : { gt: threshold });
  return {
    product,
    stockOnHand: { gt: 0 },
    OR: [
      { lowStockThreshold: null, stockOnHand: compare(fallback) },
      // Never true for a null threshold, which the line above covers.
      { stockOnHand: compare(prisma.variant.fields.lowStockThreshold) },
    ],
  };
}

const inventoryOrder: Prisma.VariantOrderByWithRelationInput[] = [
  { product: { title: "asc" } },
  { productId: "asc" },
  ...variantOrder,
];

/** The variants that stock quantities and values count: tracked and active, of an active product. */
export const countedVariants = {
  active: true,
  product: { active: true, trackStock: true },
} satisfies Prisma.VariantWhereInput;

/** Every counted variant, in the inventory list's order. */
export async function listCountedRows(): Promise<InventoryRow[]> {
  const fallback = await defaultThreshold();
  const rows = await prisma.variant.findMany({ where: countedVariants, select: rowSelect, orderBy: inventoryOrder });
  return rows.map((row) => toInventoryRow(row, fallback));
}

export async function listInventory({
  q,
  categoryId,
  state,
  active,
  ...page
}: InventoryQuery): Promise<Paged<InventoryRow>> {
  const fallback = await defaultThreshold();
  const and: Prisma.VariantWhereInput[] = [];
  if (q) {
    const match = { contains: likeLiteral(q), mode: "insensitive" } as const;
    and.push({ OR: [{ sku: match }, { product: { title: match } }] });
  }
  if (categoryId) and.push({ product: { categoryId } });
  if (state) and.push(stateWhere(state, fallback));
  const where: Prisma.VariantWhereInput = { active, AND: and };

  const [rows, total] = await prisma.$transaction([
    prisma.variant.findMany({
      where,
      select: rowSelect,
      orderBy: inventoryOrder,
      ...pageArgs(page),
    }),
    prisma.variant.count({ where }),
  ]);
  return { items: rows.map((row) => toInventoryRow(row, fallback)), page: page.page, pageSize: page.pageSize, total };
}

export function updateVariant(variantId: string, input: UpdateVariantInput, userId: string): Promise<InventoryRow> {
  return prisma.$transaction(async (tx) => {
    // The strength recomputeMinPrice needs, taken before the variant to keep the lock order.
    const { productId, ...before } = await lockVariant(tx, variantId, Prisma.sql`FOR NO KEY UPDATE`);

    await tx.variant.update({ where: { id: variantId }, data: input });
    if (input.active !== undefined) await recomputeMinPrice(tx, productId);
    // The product form writes these too, so a copy of it opened before this change must not save over it.
    const changed =
      (input.active !== undefined && input.active !== before.active) ||
      (input.lowStockThreshold !== undefined && input.lowStockThreshold !== before.lowStockThreshold);
    if (changed) await tx.product.update({ where: { id: productId }, data: { version: { increment: 1 } } });
    await audit(tx, userId, "update", "Variant", variantId);

    const row = await tx.variant.findUniqueOrThrow({ where: { id: variantId }, select: rowSelect });
    return toInventoryRow(row, await defaultThreshold(tx));
  });
}

// Ledger

export type LedgerFilters = Omit<LedgerQuery, "page" | "pageSize">;

const newestFirst: Prisma.StockMovementOrderByWithRelationInput[] = [{ createdAt: "desc" }, { id: "desc" }];

/** from and to are whole days, both included. */
export function ledgerWhere({
  variantId,
  productId,
  reason,
  from,
  to,
}: LedgerFilters): Prisma.StockMovementWhereInput {
  return {
    variantId,
    reason,
    variant: productId ? { productId } : undefined,
    createdAt: { gte: from ? startOfDay(from) : undefined, lt: to ? endOfDay(to) : undefined },
  };
}

export async function listLedger({ page, pageSize, ...filters }: LedgerQuery): Promise<Paged<StockMovement>> {
  const where = ledgerWhere(filters);
  const [rows, total] = await prisma.$transaction([
    prisma.stockMovement.findMany({
      where,
      select: movementSelect,
      orderBy: newestFirst,
      ...pageArgs({ page, pageSize }),
    }),
    prisma.stockMovement.count({ where }),
  ]);
  return { items: rows.map(toStockMovement), page, pageSize, total };
}

const BATCH = 500;

/** Every matching movement, newest first, a batch at a time. */
export async function* ledgerBatches(filters: LedgerFilters): AsyncGenerator<StockMovement[]> {
  let after: Prisma.StockMovementWhereInput = {};
  for (;;) {
    const rows = await prisma.stockMovement.findMany({
      where: { AND: [ledgerWhere(filters), after] },
      select: movementSelect,
      orderBy: newestFirst,
      take: BATCH,
    });
    if (rows.length) yield rows.map(toStockMovement);
    if (rows.length < BATCH) return;

    // Continue after the last row, not at an offset: new movements would shift every offset.
    const { createdAt, id } = rows[rows.length - 1]!;
    after = { OR: [{ createdAt: { lt: createdAt } }, { createdAt, id: { lt: id } }] };
  }
}
