import type { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { stockStatus, type StockInfo } from "../inventory/stock-status.js";
import { mediaSelect } from "../media/service.js";
import { categorySelect, type Category } from "./service.js";

// What the public may see of the catalogue, and in what shape. Nothing here may carry
// stockOnHand, sku or lowStockThreshold into a result.

// The part of visibility that is the product's own, apart from its category.
const sellableWhere = { active: true, variants: { some: { active: true } } } satisfies Prisma.ProductWhereInput;

/** A product is public when it is active, its category is, and it has an active variant. */
export const visibleProductWhere = { ...sellableWhere, category: { active: true } } satisfies Prisma.ProductWhereInput;

/** Everything toProductCard needs. */
export const productCardSelect = {
  id: true,
  title: true,
  slug: true,
  trackStock: true,
  category: { select: { slug: true, shortName: true } },
  images: {
    select: { id: true, media: { select: mediaSelect }, colourId: true, display: true, order: true },
    orderBy: [{ order: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    take: 1,
  },
  variants: {
    where: { active: true },
    select: { pricePaise: true, salePricePaise: true, stockOnHand: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  },
} satisfies Prisma.ProductSelect;

type ProductCardRow = Prisma.ProductGetPayload<{ select: typeof productCardSelect }>;

export type ProductCard = {
  id: string;
  title: string;
  slug: string;
  category: { slug: string; shortName: string };
  image: ProductCardRow["images"][number] | null;
  pricePaise: number | null;
  salePricePaise: number | null;
  hasPriceRange: boolean;
  stock: StockInfo;
};

/** For a visible product. defaultThreshold is the shop's: variant thresholds do not apply to a whole product. */
export function toProductCard(row: ProductCardRow, defaultThreshold: number): ProductCard {
  const { id, title, slug, category, images, variants, trackStock } = row;
  const priced = variants
    .flatMap((variant) => {
      const price = variant.salePricePaise ?? variant.pricePaise;
      return price === null ? [] : [{ ...variant, price }];
    })
    .sort((a, b) => a.price - b.price);
  const cheapest = priced[0];
  const onHand = variants.reduce((total, variant) => total + variant.stockOnHand, 0);

  return {
    id,
    title,
    slug,
    category,
    image: images[0] ?? null,
    pricePaise: cheapest?.pricePaise ?? null,
    salePricePaise: cheapest?.salePricePaise ?? null,
    hasPriceRange: new Set(priced.map((variant) => variant.price)).size > 1,
    stock: stockStatus(trackStock, onHand, defaultThreshold),
  };
}

export type PublicCategory = Category & { productCount: number };

/** Active categories matching where, each with the number of products the public can see in it. */
export async function findPublicCategories(where: Prisma.CategoryWhereInput = {}): Promise<PublicCategory[]> {
  const rows = await prisma.category.findMany({
    where: { AND: [where, { active: true }] },
    select: { ...categorySelect, _count: { select: { products: { where: sellableWhere } } } },
    orderBy: [{ order: "asc" }, { createdAt: "asc" }],
  });
  return rows.map(({ _count, ...category }) => ({ ...category, productCount: _count.products }));
}
