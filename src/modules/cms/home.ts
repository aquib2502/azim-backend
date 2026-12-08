import { prisma } from "../../lib/prisma.js";
import {
  findPublicCategories,
  productCardSelect,
  toProductCard,
  visibleProductWhere,
  type ProductCard,
  type PublicCategory,
} from "../catalog/public.js";
import { defaultThreshold } from "../inventory/service.js";
import { mediaSelect, type Media } from "../media/service.js";
import type { SectionContent } from "./schema.js";
import { sectionOrder, sectionSelect, toHomeSection, type HomeSection } from "./service.js";

// The home page as the store sees it: ids replaced by what they name, in the chosen order.

type Content<T extends SectionContent["type"]> = Extract<SectionContent, { type: T }>["content"];
type Slide = Content<"hero">["slides"][number];
type PromoRow = Content<"promo_rows">["rows"][number];

/** A hero slide is the product's card with the way this slide shows it. */
export type PublicSlide = ProductCard & Pick<Slide, "fit" | "backdrop">;

type PublicContent =
  | { type: "hero"; content: Omit<Content<"hero">, "slides"> & { products: PublicSlide[] } }
  | {
      type: "category_tiles";
      content: Omit<Content<"category_tiles">, "categoryIds"> & { categories: PublicCategory[] };
    }
  | { type: "product_row"; content: Omit<Content<"product_row">, "productIds"> & { products: ProductCard[] } }
  | { type: "collection_banner"; content: Omit<Content<"collection_banner">, "mediaIds"> & { media: Media[] } }
  | { type: "promo_rows"; content: { rows: (Omit<PromoRow, "mediaId"> & { media: Media })[] } }
  | { type: "recommend_teaser"; content: Content<"recommend_teaser"> }
  | { type: "feature_points"; content: Content<"feature_points"> };

export type PublicSection = PublicContent & { id: string; order: number; active: boolean };

type Found = {
  products: Map<string, ProductCard>;
  categories: Map<string, PublicCategory>;
  media: Map<string, Media>;
};

const byId = <T extends { id: string }>(items: T[]) => new Map(items.map((item) => [item.id, item]));

const pick = <T>(ids: string[], found: Map<string, T>): T[] => ids.flatMap((id) => found.get(id) ?? []);

/** Reads everything the sections name at once, so the number of queries does not grow with them. */
async function lookUp(sections: HomeSection[]): Promise<Found> {
  const productIds: string[] = [];
  const categoryIds: string[] = [];
  const mediaIds: string[] = [];
  for (const { type, content } of sections) {
    if (type === "hero") productIds.push(...content.slides.map((slide) => slide.productId));
    if (type === "product_row") productIds.push(...content.productIds);
    if (type === "category_tiles") categoryIds.push(...content.categoryIds);
    if (type === "collection_banner") mediaIds.push(...content.mediaIds);
    if (type === "promo_rows") mediaIds.push(...content.rows.map((row) => row.mediaId));
  }

  const [products, threshold, categories, media] = await Promise.all([
    prisma.product.findMany({
      where: { ...visibleProductWhere, id: { in: productIds } },
      select: productCardSelect,
    }),
    defaultThreshold(),
    findPublicCategories({ id: { in: categoryIds } }),
    prisma.media.findMany({ where: { id: { in: mediaIds } }, select: mediaSelect }),
  ]);
  return {
    products: byId(products.map((row) => toProductCard(row, threshold))),
    categories: byId(categories),
    media: byId(media),
  };
}

/** Null when the section has nothing left to show. */
function resolve(section: HomeSection, found: Found): PublicSection | null {
  const { id, order, active } = section;
  const shown = (items: unknown[], publicContent: PublicContent): PublicSection | null =>
    items.length ? { id, order, active, ...publicContent } : null;

  switch (section.type) {
    case "hero": {
      const { slides, ...content } = section.content;
      const products = slides.flatMap(({ productId, fit, backdrop }) => {
        const card = found.products.get(productId);
        return card ? [{ ...card, fit, backdrop }] : [];
      });
      return shown(products, { type: section.type, content: { ...content, products } });
    }
    case "category_tiles": {
      const { categoryIds, ...content } = section.content;
      const categories = pick(categoryIds, found.categories);
      return shown(categories, { type: section.type, content: { ...content, categories } });
    }
    case "product_row": {
      const { productIds, ...content } = section.content;
      const products = pick(productIds, found.products);
      return shown(products, { type: section.type, content: { ...content, products } });
    }
    case "collection_banner": {
      // Shown even without images: its words and button stand on their own.
      const { mediaIds, ...content } = section.content;
      const media = pick(mediaIds, found.media);
      return { id, order, active, type: section.type, content: { ...content, media } };
    }
    case "promo_rows": {
      const rows = section.content.rows.flatMap(({ mediaId, ...row }) => {
        const media = found.media.get(mediaId);
        return media ? [{ ...row, media }] : [];
      });
      return shown(rows, { type: section.type, content: { rows } });
    }
    case "recommend_teaser":
      return { id, order, active, type: section.type, content: section.content };
    case "feature_points":
      return shown(section.content.points, { type: section.type, content: section.content });
  }
}

/** Active sections in order, without what the public may not see. */
export async function resolveHome(): Promise<PublicSection[]> {
  const rows = await prisma.homeSection.findMany({
    where: { active: true },
    select: sectionSelect,
    orderBy: sectionOrder,
  });
  const sections = rows.map(toHomeSection);
  const found = await lookUp(sections);
  return sections.flatMap((section) => resolve(section, found) ?? []);
}
