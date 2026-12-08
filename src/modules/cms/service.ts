import { Prisma } from "../../generated/prisma/client.js";
import { audit } from "../../lib/audit.js";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../lib/prisma.js";
import {
  PAGE_SLUGS,
  sectionSchema,
  type CreateSectionInput,
  type PageInput,
  type PageSlug,
  type SectionContent,
  type UpdateSectionInput,
} from "./schema.js";

type Tx = Prisma.TransactionClient;

const invalid = (fields: Record<string, string>) => new AppError("VALIDATION", "Invalid input", fields);

// Home sections

export type HomeSection = SectionContent & { id: string; order: number; active: boolean };

export const sectionSelect = { id: true, type: true, content: true, order: true, active: true } as const;
export const sectionOrder: Prisma.HomeSectionOrderByWithRelationInput[] = [
  { order: "asc" },
  { createdAt: "asc" },
  { id: "asc" },
];

/** Content is only ever written after sectionSchema has parsed it. */
export const toHomeSection = (row: Prisma.HomeSectionGetPayload<{ select: typeof sectionSelect }>) =>
  row as unknown as HomeSection;

const sectionNotFound = () => new AppError("NOT_FOUND", "Section not found");

type Reference = { field: string; id: string };

/** Every record the content names, with the path of the field that names it. */
function references({ type, content }: SectionContent) {
  const products: Reference[] = [];
  const categories: Reference[] = [];
  const media: Reference[] = [];

  if (type === "hero") {
    content.slides.forEach(({ productId }, i) => {
      products.push({ field: `content.slides.${i}.productId`, id: productId });
    });
  } else if (type === "product_row") {
    products.push(...content.productIds.map((id, i) => ({ field: `content.productIds.${i}`, id })));
  } else if (type === "category_tiles") {
    categories.push(...content.categoryIds.map((id, i) => ({ field: `content.categoryIds.${i}`, id })));
  } else if (type === "collection_banner") {
    media.push(...content.mediaIds.map((id, i) => ({ field: `content.mediaIds.${i}`, id })));
  } else if (type === "promo_rows") {
    media.push(...content.rows.map((row, i) => ({ field: `content.rows.${i}.mediaId`, id: row.mediaId })));
  }
  return { products, categories, media };
}

/**
 * Section content is JSON, so no foreign key checks these ids. The images are locked until the
 * transaction ends: deleteMedia then waits, and finds this section when it looks for uses. A product
 * or category may still be deleted later; the public view leaves it out.
 */
async function checkReferences(tx: Tx, section: SectionContent): Promise<void> {
  const { products, categories, media } = references(section);
  const idsOf = (refs: Reference[]) => refs.map((ref) => ref.id);
  const where = (refs: Reference[]) => ({ where: { id: { in: idsOf(refs) } }, select: { id: true } });
  const fields: Record<string, string> = {};
  const check = (refs: Reference[], found: { id: string }[], message: string) => {
    const known = new Set(found.map((row) => row.id));
    for (const { field, id } of refs) if (!known.has(id)) fields[field] = message;
  };

  if (products.length) check(products, await tx.product.findMany(where(products)), "Product not found");
  if (categories.length) check(categories, await tx.category.findMany(where(categories)), "Category not found");
  if (media.length) {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Media" WHERE id IN (${Prisma.join(idsOf(media))}) ORDER BY id FOR SHARE`;
    check(media, locked, "Image not found");
  }

  if (Object.keys(fields).length) throw invalid(fields);
}

export async function listSections(): Promise<HomeSection[]> {
  const rows = await prisma.homeSection.findMany({ select: sectionSelect, orderBy: sectionOrder });
  return rows.map(toHomeSection);
}

/** Expects input parsed by createSectionSchema. userId is null for system actions such as seeding. */
export function createSection(input: CreateSectionInput, userId: string | null): Promise<HomeSection> {
  return prisma.$transaction(async (tx) => {
    await checkReferences(tx, input);
    const { _max } = await tx.homeSection.aggregate({ _max: { order: true } });
    const row = await tx.homeSection.create({
      data: { type: input.type, content: input.content, active: input.active, order: (_max.order ?? -1) + 1 },
      select: sectionSelect,
    });
    await audit(tx, userId, "create", "HomeSection", row.id);
    return toHomeSection(row);
  });
}

/** The type of a section never changes; content, when sent, replaces the old content whole. */
export function updateSection(id: string, input: UpdateSectionInput, userId: string): Promise<HomeSection> {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.homeSection.findUnique({ where: { id }, select: { type: true } });
    if (!existing) throw sectionNotFound();
    if (input.type !== undefined && input.type !== existing.type) {
      throw invalid({ type: "The type of a section cannot change" });
    }

    let content: SectionContent["content"] | undefined;
    if (input.content !== undefined) {
      const section = sectionSchema.parse({ type: existing.type, content: input.content });
      await checkReferences(tx, section);
      content = section.content;
    }

    const [row] = await tx.homeSection.updateManyAndReturn({
      where: { id },
      data: { content, active: input.active },
      select: sectionSelect,
    });
    // Deleted since we read it.
    if (!row) throw sectionNotFound();
    await audit(tx, userId, "update", "HomeSection", id);
    return toHomeSection(row);
  });
}

/** ids must name every section once, so a stale list cannot leave two in the same place. */
export function orderSections(ids: string[], userId: string): Promise<void> {
  return prisma.$transaction(async (tx) => {
    // Locked, so two reorders cannot interleave and none of these can be deleted meanwhile.
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "HomeSection" ORDER BY id FOR UPDATE`;
    const existing = new Set(rows.map((row) => row.id));
    const sent = new Set(ids);
    if (ids.length !== existing.size || sent.size !== existing.size || !ids.every((id) => existing.has(id))) {
      throw invalid({ ids: "List every section exactly once" });
    }
    for (const [order, id] of ids.entries()) await tx.homeSection.update({ where: { id }, data: { order } });
    await audit(tx, userId, "reorder", "HomeSection", "all");
  });
}

export function deleteSection(id: string, userId: string): Promise<void> {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.homeSection.deleteMany({ where: { id } });
    if (count === 0) throw sectionNotFound();
    await audit(tx, userId, "delete", "HomeSection", id);
  });
}

// Pages

export type Page = { slug: PageSlug; title: string; body: string; active: boolean };

const pageSelect = { slug: true, title: true, body: true, active: true } as const;

const DEFAULT_TITLES: Record<PageSlug, string> = {
  about: "About",
  contact: "Contact",
  faq: "FAQ",
  shipping: "Shipping",
  returns: "Returns",
  privacy: "Privacy",
  terms: "Terms",
};

const pageNotFound = () => new AppError("NOT_FOUND", "Page not found");

function pageSlug(slug: string): PageSlug {
  const known = PAGE_SLUGS.find((candidate) => candidate === slug);
  if (!known) throw pageNotFound();
  return known;
}

/** In the order of PAGE_SLUGS. */
function inOrder<T extends { slug: string }>(pages: T[]): T[] {
  const bySlug = new Map(pages.map((page) => [page.slug, page]));
  return PAGE_SLUGS.flatMap((slug) => bySlug.get(slug) ?? []);
}

/** All seven, for the admin. Missing ones are created, inactive and empty. */
export async function listPages(): Promise<Page[]> {
  const find = () => prisma.page.findMany({ where: { slug: { in: [...PAGE_SLUGS] } }, select: pageSelect });
  let pages = await find();
  if (pages.length < PAGE_SLUGS.length) {
    await prisma.page.createMany({
      data: PAGE_SLUGS.map((slug) => ({ slug, title: DEFAULT_TITLES[slug] })),
      skipDuplicates: true,
    });
    pages = await find();
  }
  return inOrder(pages) as Page[];
}

/** Expects input parsed by pageSchema. userId is null for system actions such as seeding. */
export function savePage(slug: string, input: PageInput, userId: string | null): Promise<Page> {
  const known = pageSlug(slug);
  return prisma.$transaction(async (tx) => {
    const { id, ...page } = await tx.page.upsert({
      where: { slug: known },
      create: { slug: known, ...input },
      update: input,
      select: { id: true, ...pageSelect },
    });
    await audit(tx, userId, "update", "Page", id);
    return page as Page;
  });
}

/** For the store: an inactive page is as absent as an unknown one. */
export async function getPublicPage(slug: string): Promise<Page> {
  const page = await prisma.page.findUnique({ where: { slug: pageSlug(slug), active: true }, select: pageSelect });
  if (!page) throw pageNotFound();
  return page as Page;
}

export async function listPublicPages(): Promise<Pick<Page, "slug" | "title">[]> {
  const pages = await prisma.page.findMany({ where: { active: true }, select: { slug: true, title: true } });
  return inOrder(pages) as Pick<Page, "slug" | "title">[];
}
