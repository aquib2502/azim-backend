/**
 * Imports the old storefront's content: categories, products, pictures, home page, pages and settings.
 *
 * It only ever adds what is missing. When it finishes it leaves a marker in the audit log, and from
 * then on does nothing at all, so what the owner changes or deletes stays that way. A run that stops
 * part way leaves no marker, and the next run completes it.
 */
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { audit } from "../../src/lib/audit.js";
import { logger } from "../../src/lib/logger.js";
import { prisma } from "../../src/lib/prisma.js";
import { createCategorySchema, productSchema } from "../../src/modules/catalog/schema.js";
import { createCategory, createProduct } from "../../src/modules/catalog/service.js";
import { createSectionSchema } from "../../src/modules/cms/schema.js";
import { createSection, listPages } from "../../src/modules/cms/service.js";
import { saveImage } from "../../src/modules/media/service.js";
import { settingsSchema } from "../../src/modules/settings/schema.js";
import { getSettings, saveSettings } from "../../src/modules/settings/service.js";
import { categories, footerBlurb, homeSections, products } from "./data.js";

const IMAGES = new URL("./images/", import.meta.url);
const MARKER = { entity: "Seed", entityId: "storefront" };

/** Record ids by the id the old store used. */
type Ids = Map<string, string>;

function lookUp(ids: Ids, what: string) {
  return (key: string): string => {
    const id = ids.get(key);
    if (!id) throw new Error(`The seed data names an unknown ${what}: ${key}`);
    return id;
  };
}

/** One media record per product picture, shared by whatever shows it. Found again by its alt text. */
async function seedPictures(): Promise<Ids> {
  const ids: Ids = new Map();
  for (const { id, name, image } of products) {
    const existing = await prisma.media.findFirst({ where: { alt: name }, select: { id: true } });
    const media = existing ?? (await saveImage(await readFile(new URL(basename(image), IMAGES)), name));
    ids.set(id, media.id);
  }
  return ids;
}

async function seedCategories(picture: (id: string) => string): Promise<Ids> {
  const ids: Ids = new Map();
  for (const [order, category] of categories.entries()) {
    const { id: slug, name, short, description, imageDisplay } = category;
    const existing = await prisma.category.findUnique({ where: { slug }, select: { id: true } });
    const input = () =>
      createCategorySchema.parse({
        name,
        shortName: short,
        slug,
        description,
        imageId: category.picture && picture(category.picture),
        imageDisplay,
        order,
      });
    ids.set(slug, (existing ?? (await createCategory(input(), null))).id);
  }
  return ids;
}

/** One at a time and in the old order: the store's default sort follows creation order. */
async function seedProducts(category: (id: string) => string, picture: (id: string) => string): Promise<Ids> {
  const ids: Ids = new Map();
  for (const product of products) {
    const existing = await prisma.product.findUnique({ where: { slug: product.slug }, select: { id: true } });
    const input = () =>
      productSchema.parse({
        title: product.name,
        slug: product.slug,
        description: product.description,
        categoryId: category(product.category),
        active: true,
        featured: product.featured ?? false,
        tags: product.tags,
        needs: product.needs,
        audiences: product.audiences,
        purposes: product.purposes,
        images: [{ mediaId: picture(product.id), colourId: null, display: product.display, order: 0 }],
        variants: [
          {
            size: null,
            colourId: null,
            pricePaise: product.price === undefined ? null : product.price * 100,
            salePricePaise: null,
            lowStockThreshold: null,
            active: true,
          },
        ],
      });
    ids.set(product.id, (existing ?? (await createProduct(input(), null))).id);
  }
  return ids;
}

export async function runSeed(): Promise<void> {
  if (await prisma.auditLog.count({ where: MARKER })) {
    logger.info("Already seeded: nothing changed");
    return;
  }

  const picture = lookUp(await seedPictures(), "picture");
  const category = lookUp(await seedCategories(picture), "category");
  const product = lookUp(await seedProducts(category, picture), "product");

  // The home page has one section of each type.
  for (const section of homeSections({ product, category, picture })) {
    if (await prisma.homeSection.count({ where: { type: section.type } })) continue;
    await createSection(createSectionSchema.parse(section), null);
  }

  // Reading the settings creates them with the shop's details; only the footer sentence is left.
  const settings = await getSettings();
  if (!settings.footerBlurb) await saveSettings(settingsSchema.parse({ ...settings, footerBlurb }), null);

  // Creates the seven pages, inactive and empty: their words are the owner's to write.
  await listPages();

  await audit(prisma, null, "seed", MARKER.entity, MARKER.entityId);
  logger.info("Seed complete");
}
