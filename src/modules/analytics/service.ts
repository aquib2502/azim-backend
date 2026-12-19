import { MovementReason } from "../../generated/prisma/enums.js";
import { dayOf, daysBetween } from "../../lib/dates.js";
import { prisma } from "../../lib/prisma.js";
import { variantOrder } from "../catalog/service.js";
import {
  countedVariants,
  ledgerWhere,
  listCountedRows,
  listLedger,
  variantLabel,
  type InventoryRow,
  type StockMovement,
} from "../inventory/service.js";

const LIST = 10;
const NOT_MOVED = 20;

export type Dashboard = {
  activeProducts: number;
  activeVariants: number;
  trackedCount: number;
  /** Every category with something on sale: its items, and the pieces counted among them. */
  byCategory: { categoryName: string; items: number; pieces: number }[];
  unitsInStock: number;
  stockValuePaise: number;
  unpricedUnits: number;
  low: InventoryRow[];
  soldOut: InventoryRow[];
  lowCount: number;
  soldOutCount: number;
  recent: StockMovement[];
};

/**
 * The product and variant counts take every active variant of an active product, tracked or not. The
 * stock figures and lists take only the tracked ones. recent is the ledger as it is.
 */
export async function getDashboard(): Promise<Dashboard> {
  const [activeProducts, onSale, rows, recent] = await Promise.all([
    prisma.product.count({ where: { active: true, variants: { some: { active: true } } } }),
    prisma.variant.findMany({
      where: { active: true, product: { active: true } },
      select: { product: { select: { category: { select: { name: true } } } } },
    }),
    listCountedRows(),
    listLedger({ page: 1, pageSize: LIST }),
  ]);

  let unitsInStock = 0;
  let stockValuePaise = 0;
  let unpricedUnits = 0;
  for (const { stockOnHand, pricePaise, salePricePaise } of rows) {
    const price = salePricePaise ?? pricePaise;
    unitsInStock += stockOnHand;
    if (price === null) unpricedUnits += stockOnHand;
    else stockValuePaise += price * stockOnHand;
  }

  // The sort is stable, so rows with equal stock stay in the inventory list's order.
  const low = rows.filter((row) => row.state === "low").sort((a, b) => a.stockOnHand - b.stockOnHand);
  const soldOut = rows.filter((row) => row.state === "sold_out");

  const categories = new Map<string, { categoryName: string; items: number; pieces: number }>();
  for (const { product } of onSale) {
    const categoryName = product.category.name;
    const entry = categories.get(categoryName) ?? { categoryName, items: 0, pieces: 0 };
    entry.items += 1;
    categories.set(categoryName, entry);
  }
  for (const { categoryName, stockOnHand } of rows) categories.get(categoryName)!.pieces += stockOnHand;

  return {
    activeProducts,
    activeVariants: onSale.length,
    byCategory: [...categories.values()].sort((a, b) => b.items - a.items || a.categoryName.localeCompare(b.categoryName)),
    trackedCount: rows.length,
    unitsInStock,
    stockValuePaise,
    unpricedUnits,
    low: low.slice(0, LIST),
    soldOut: soldOut.slice(0, LIST),
    lowCount: low.length,
    soldOutCount: soldOut.length,
    recent: recent.items,
  };
}

export type Analytics = {
  daily: { date: string; added: number; removed: number }[];
  byReason: { reason: MovementReason; units: number }[];
  byCategory: { categoryName: string; added: number; removed: number }[];
  mostMoved: { variantId: string; label: string; units: number }[];
  notMoved: { variantId: string; label: string; stockOnHand: number }[];
};

const labelSelect = {
  id: true,
  size: true,
  colour: { select: { name: true } },
  product: { select: { title: true, category: { select: { id: true, name: true } } } },
} as const;

/** The product's title, then the size and colour if it has any. */
const label = (variant: { size: string | null; colour: { name: string } | null; product: { title: string } }) =>
  [variant.product.title, variantLabel(variant)].filter(Boolean).join(" - ");

type Flow = { added: number; removed: number };

function count(flow: Flow, quantity: number): void {
  if (quantity > 0) flow.added += quantity;
  else flow.removed -= quantity;
}

/**
 * from and to are whole days, both included, as parsed by analyticsQuerySchema. The movement figures
 * cover every variant, whatever it is now; names and categories are the current ones.
 */
export async function getAnalytics(from: string, to: string): Promise<Analytics> {
  const where = ledgerWhere({ from, to });
  const [movements, still] = await Promise.all([
    prisma.stockMovement.findMany({
      where,
      select: { variantId: true, reason: true, quantity: true, createdAt: true },
    }),
    prisma.variant.findMany({
      where: { ...countedVariants, stockOnHand: { gt: 0 }, movements: { none: where } },
      select: { ...labelSelect, stockOnHand: true },
      orderBy: [{ stockOnHand: "desc" }, { product: { title: "asc" } }, { productId: "asc" }, ...variantOrder],
      take: NOT_MOVED,
    }),
  ]);
  const variants = await prisma.variant.findMany({
    where: { id: { in: [...new Set(movements.map((movement) => movement.variantId))] } },
    select: labelSelect,
  });
  const variantById = new Map(variants.map((variant) => [variant.id, variant]));

  const daily = new Map(daysBetween(from, to).map((date) => [date, { date, added: 0, removed: 0 }]));
  const reasons = new Map<MovementReason, number>();
  const categories = new Map<string, Flow & { categoryName: string }>();
  const units = new Map<string, number>();

  for (const { variantId, reason, quantity, createdAt } of movements) {
    const moved = Math.abs(quantity);
    count(daily.get(dayOf(createdAt))!, quantity);
    reasons.set(reason, (reasons.get(reason) ?? 0) + moved);
    units.set(variantId, (units.get(variantId) ?? 0) + moved);

    const { category } = variantById.get(variantId)!.product;
    const flow = categories.get(category.id) ?? { categoryName: category.name, added: 0, removed: 0 };
    count(flow, quantity);
    categories.set(category.id, flow);
  }

  const mostMoved = [...units]
    .map(([variantId, moved]) => ({ variantId, label: label(variantById.get(variantId)!), units: moved }))
    .sort((a, b) => b.units - a.units || a.label.localeCompare(b.label) || a.variantId.localeCompare(b.variantId))
    .slice(0, LIST);

  return {
    daily: [...daily.values()],
    byReason: Object.values(MovementReason)
      .filter((reason) => reasons.has(reason))
      .map((reason) => ({ reason, units: reasons.get(reason)! })),
    byCategory: [...categories.values()].sort((a, b) => a.categoryName.localeCompare(b.categoryName)),
    mostMoved,
    notMoved: still.map((variant) => ({
      variantId: variant.id,
      label: label(variant),
      stockOnHand: variant.stockOnHand,
    })),
  };
}
