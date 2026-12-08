import type { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { stockStatus, type StockInfo } from "../inventory/stock-status.js";
import { mediaSelect } from "../media/service.js";
import { categorySelect, colourSelect, type Category, type Colour } from "./service.js";

// What the public may see of the catalogue, and in what shape. Nothing here may carry
// stockOnHand, sku or lowStockThreshold into a result.

// The part of visibility that is the product's own, apart from its category.
const sellableWhere = { active: true, variants: { some: { active: true } } } satisfies Prisma.ProductWhereInput;

/** A product is public when it is active, its category is, and it has an active variant. */
export const visibleProductWhere = { ...sellableWhere, category: { active: true } } satisfies Prisma.ProductWhereInput;

export const visibleVariantWhere = { active: true, product: visibleProductWhere } satisfies Prisma.VariantWhereInput;

export const productImageSelect = {
  id: true,
  media: { select: mediaSelect },
  colourId: true,
  display: true,
  order: true,
} satisfies Prisma.ProductImageSelect;

export const productImageOrder: Prisma.ProductImageOrderByWithRelationInput[] = [
  { order: "asc" },
  { createdAt: "asc" },
  { id: "asc" },
];

/** Everything toProductCard needs. */
export const productCardSelect = {
  id: true,
  title: true,
  slug: true,
  trackStock: true,
  category: { select: { slug: true, shortName: true } },
  images: { select: productImageSelect, orderBy: productImageOrder, take: 1 },
  variants: {
    where: { active: true },
    select: { pricePaise: true, salePricePaise: true, stockOnHand: true, lowStockThreshold: true },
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

/**
 * The stock of a whole product, counted against the shop's default threshold. But when any variant is in
 * stock by its own threshold, so is the product: a total shown beside that variant would give away its
 * exact quantity.
 */
function productStock(
  trackStock: boolean,
  variants: ProductCardRow["variants"],
  defaultThreshold: number,
): StockInfo {
  const someInStock = variants.some(
    ({ stockOnHand, lowStockThreshold }) =>
      stockStatus(trackStock, stockOnHand, lowStockThreshold ?? defaultThreshold).state === "in_stock",
  );
  if (someInStock) return { state: "in_stock", remaining: null };
  const onHand = variants.reduce((total, variant) => total + variant.stockOnHand, 0);
  return stockStatus(trackStock, onHand, defaultThreshold);
}

/** For a visible product. defaultThreshold is the shop's. */
export function toProductCard(row: ProductCardRow, defaultThreshold: number): ProductCard {
  const { id, title, slug, category, images, variants, trackStock } = row;
  const priced = variants
    .flatMap((variant) => {
      const price = variant.salePricePaise ?? variant.pricePaise;
      return price === null ? [] : [{ ...variant, price }];
    })
    .sort((a, b) => a.price - b.price);
  const cheapest = priced[0];

  return {
    id,
    title,
    slug,
    category,
    image: images[0] ?? null,
    pricePaise: cheapest?.pricePaise ?? null,
    salePricePaise: cheapest?.salePricePaise ?? null,
    hasPriceRange: new Set(priced.map((variant) => variant.price)).size > 1,
    stock: productStock(trackStock, variants, defaultThreshold),
  };
}

/** Everything toPublicProduct needs. */
export const publicProductSelect = {
  ...productCardSelect,
  description: true,
  category: { select: { slug: true, shortName: true, sizeGuide: true } },
  images: { select: productImageSelect, orderBy: productImageOrder },
  variants: {
    ...productCardSelect.variants,
    select: {
      ...productCardSelect.variants.select,
      id: true,
      size: true,
      colour: { select: colourSelect },
    },
  },
} satisfies Prisma.ProductSelect;

type PublicProductRow = Prisma.ProductGetPayload<{ select: typeof publicProductSelect }>;

export type PublicVariant = {
  id: string;
  size: string | null;
  colour: Colour | null;
  pricePaise: number | null;
  salePricePaise: number | null;
  stock: StockInfo;
};

export type PublicProduct = Pick<ProductCard, "id" | "title" | "slug" | "category" | "stock"> & {
  description: string;
  images: PublicProductRow["images"];
  variants: PublicVariant[];
  sizeGuide: PublicProductRow["category"]["sizeGuide"];
};

/** For a visible product. Every field is named, so a new column cannot slip out. */
export function toPublicProduct(row: PublicProductRow, defaultThreshold: number): PublicProduct {
  const { id, title, slug, stock } = toProductCard(row, defaultThreshold);
  return {
    id,
    title,
    slug,
    category: { slug: row.category.slug, shortName: row.category.shortName },
    stock,
    description: row.description,
    images: row.images,
    variants: row.variants.map((variant) => ({
      id: variant.id,
      size: variant.size,
      colour: variant.colour,
      pricePaise: variant.pricePaise,
      salePricePaise: variant.salePricePaise,
      stock: stockStatus(row.trackStock, variant.stockOnHand, variant.lowStockThreshold ?? defaultThreshold),
    })),
    sizeGuide: row.category.sizeGuide,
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
