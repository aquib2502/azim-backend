import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../lib/errors.js";
import { pageArgs, type Paged } from "../../lib/pagination.js";
import { prisma } from "../../lib/prisma.js";
import { likeLiteral } from "../../lib/strings.js";
import {
  findPublicCategories,
  productCardSelect,
  publicProductSelect,
  toProductCard,
  toPublicProduct,
  visibleProductWhere,
  visibleVariantWhere,
  type ProductCard,
  type PublicCategory,
  type PublicProduct,
} from "../catalog/public.js";
import { colourSelect, type Colour } from "../catalog/service.js";
import { listPublicPages } from "../cms/service.js";
import { defaultThreshold } from "../inventory/service.js";
import type { ListingQuery } from "./schema.js";

// Reads for the store. Nothing here writes.

const productNotFound = () => new AppError("NOT_FOUND", "Product not found");

type Where = Prisma.ProductWhereInput;
type Order = Prisma.ProductOrderByWithRelationInput;

/** Oldest first, which is also the order the shop's first products were listed in. */
const oldestFirst: Order[] = [{ createdAt: "asc" }, { id: "asc" }];
const byTitle: Order[] = [{ title: "asc" }, { id: "asc" }];

const SORTS: Record<NonNullable<ListingQuery["sort"]>, Order[]> = {
  featured: [{ featured: "desc" }, ...oldestFirst],
  az: byTitle,
  za: [{ title: "desc" }, { id: "desc" }],
  // minPricePaise is the cheapest active effective price; products without one go last either way.
  price_asc: [{ minPricePaise: { sort: "asc", nulls: "last" } }, ...byTitle],
  price_desc: [{ minPricePaise: { sort: "desc", nulls: "last" } }, ...byTitle],
};

/** Beyond this a search is not a search, and each word costs a condition. */
const MAX_WORDS = 20;

/** One condition per word: it must be in the title, the description, the category name or a tag. */
async function searchWhere(q: string): Promise<Where[]> {
  const words = [...new Set(q.toLowerCase().split(/\s+/).filter(Boolean))].slice(0, MAX_WORDS);
  if (!words.length) return [];

  // Prisma can only match a whole tag, so part of one is looked for here.
  const patterns = words.map((word) => `%${likeLiteral(word)}%`);
  const tagged = await prisma.$queryRaw<{ id: string; pattern: string }[]>`
    SELECT p.id, wanted.pattern
    FROM unnest(${patterns}::text[]) AS wanted(pattern)
    JOIN "Product" p ON EXISTS (SELECT 1 FROM unnest(p.tags) AS tag WHERE tag ILIKE wanted.pattern)`;

  return words.map((word, index) => {
    const match = { contains: likeLiteral(word), mode: "insensitive" } as const;
    const ids = tagged.filter((row) => row.pattern === patterns[index]).map((row) => row.id);
    return {
      OR: [{ title: match }, { description: match }, { category: { name: match } }, { id: { in: ids } }],
    };
  });
}

/** Size, colour, price and stock must all hold for one and the same variant. */
function variantWhere({ size, colour, minPrice, maxPrice, availability }: ListingQuery): Where[] {
  const priced = minPrice !== undefined || maxPrice !== undefined;
  if (size === undefined && colour === undefined && !priced && !availability) return [];

  const match: Prisma.VariantWhereInput = { active: true, size, colourId: colour };
  if (priced) {
    // The effective price: the sale price, or else the price.
    const range = { gte: minPrice, lte: maxPrice };
    match.OR = [{ salePricePaise: range }, { salePricePaise: null, pricePaise: range }];
  }
  if (!availability) return [{ variants: { some: match } }];

  return [
    {
      OR: [
        { trackStock: false, variants: { some: match } },
        { trackStock: true, variants: { some: { ...match, stockOnHand: { gt: 0 } } } },
      ],
    },
  ];
}

export async function listStoreProducts(query: ListingQuery): Promise<Paged<ProductCard>> {
  const { q, category, sort = "featured", page, pageSize } = query;
  const where: Where = {
    AND: [
      visibleProductWhere,
      category === undefined ? {} : { category: { slug: category } },
      ...(q === undefined ? [] : await searchWhere(q)),
      ...variantWhere(query),
    ],
  };

  // Not in a transaction: there Prisma would load the relations side by side on one connection, which
  // pg is dropping support for.
  const [rows, total, threshold] = await Promise.all([
    prisma.product.findMany({
      where,
      select: productCardSelect,
      orderBy: SORTS[sort],
      ...pageArgs({ page, pageSize }),
    }),
    prisma.product.count({ where }),
    defaultThreshold(),
  ]);
  return { items: rows.map((row) => toProductCard(row, threshold)), page, pageSize, total };
}

export async function getStoreProduct(slug: string): Promise<PublicProduct> {
  const row = await prisma.product.findUnique({
    where: { slug, AND: visibleProductWhere },
    select: publicProductSelect,
  });
  if (!row) throw productNotFound();
  return toPublicProduct(row, await defaultThreshold());
}

const RELATED = 4;

/** The same category counts 5, each shared tag or need 1: the scoring the store has always used. */
export async function relatedProducts(slug: string): Promise<ProductCard[]> {
  const scored = { id: true, categoryId: true, tags: true, needs: true } as const;
  const product = await prisma.product.findUnique({ where: { slug, AND: visibleProductWhere }, select: scored });
  if (!product) throw productNotFound();

  const others = await prisma.product.findMany({
    where: { ...visibleProductWhere, id: { not: product.id } },
    select: scored,
    orderBy: oldestFirst,
  });
  const score = (other: (typeof others)[number]) =>
    (other.categoryId === product.categoryId ? 5 : 0) +
    other.tags.filter((tag) => product.tags.includes(tag)).length +
    other.needs.filter((need) => product.needs.includes(need)).length;
  // The sort is stable, so equal scores stay oldest first.
  const ids = others
    .sort((a, b) => score(b) - score(a))
    .slice(0, RELATED)
    .map((other) => other.id);

  const [rows, threshold] = await Promise.all([
    prisma.product.findMany({ where: { ...visibleProductWhere, id: { in: ids } }, select: productCardSelect }),
    defaultThreshold(),
  ]);
  const cards = new Map(rows.map((row) => [row.id, toProductCard(row, threshold)]));
  return ids.flatMap((id) => cards.get(id) ?? []);
}

/** Every visible product with what the quiz scores. The shop is small enough to send it whole. */
export async function recommendationPool() {
  const [rows, threshold] = await Promise.all([
    prisma.product.findMany({
      where: visibleProductWhere,
      select: { ...productCardSelect, needs: true, audiences: true, purposes: true, featured: true },
      orderBy: oldestFirst,
    }),
    defaultThreshold(),
  ]);
  return rows.map((row) => ({
    ...toProductCard(row, threshold),
    needs: row.needs,
    audiences: row.audiences,
    purposes: row.purposes,
    featured: row.featured,
  }));
}

export async function getStoreCategory(slug: string): Promise<PublicCategory> {
  const [category] = await findPublicCategories({ slug });
  if (!category) throw new AppError("NOT_FOUND", "Category not found");
  return category;
}

/** Variants the public can see, in one category when its slug is given. */
const variantsIn = (category: string | undefined): Prisma.VariantWhereInput => ({
  AND: [visibleVariantWhere, category === undefined ? {} : { product: { category: { slug: category } } }],
});

export function coloursInUse(category?: string): Promise<Colour[]> {
  return prisma.colour.findMany({
    where: { variants: { some: variantsIn(category) } },
    select: colourSelect,
    orderBy: { name: "asc" },
  });
}

const LETTER_SIZES = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "2XL", "XXXL", "3XL", "4XL"];
const rank = (size: string) => {
  const index = LETTER_SIZES.indexOf(size.toUpperCase());
  return index === -1 ? LETTER_SIZES.length : index;
};

/** Letter sizes from small to large, then the rest with their numbers in numeric order. */
export async function sizesInUse(category?: string): Promise<string[]> {
  const rows = await prisma.variant.findMany({
    where: { AND: [variantsIn(category), { size: { not: null } }] },
    select: { size: true },
    distinct: ["size"],
  });
  return rows
    .flatMap((row) => row.size ?? [])
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, "en", { numeric: true }));
}

export async function sitemap(): Promise<{ products: string[]; categories: string[]; pages: string[] }> {
  const [products, categories, pages] = await Promise.all([
    prisma.product.findMany({ where: visibleProductWhere, select: { slug: true }, orderBy: oldestFirst }),
    findPublicCategories(),
    listPublicPages(),
  ]);
  const slugs = (rows: { slug: string }[]) => rows.map((row) => row.slug);
  return { products: slugs(products), categories: slugs(categories), pages: slugs(pages) };
}
