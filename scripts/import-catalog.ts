/**
 * Imports a folder of categories, products and pictures, then builds the home page from them:
 *
 *   npm run catalog:import -- <folder holding catalog.json and images/>
 *
 * It only adds what is missing, matching categories and products by slug, so it is safe to run again.
 * No prices are set: the store shows "Price on request".
 */
import { readFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { z } from "zod";
import { Need } from "../src/generated/prisma/enums.js";
import { logger } from "../src/lib/logger.js";
import { prisma } from "../src/lib/prisma.js";
import { slugify } from "../src/lib/slug.js";
import { createCategorySchema, productSchema } from "../src/modules/catalog/schema.js";
import { createCategory, createProduct } from "../src/modules/catalog/service.js";
import { createSectionSchema } from "../src/modules/cms/schema.js";
import { createSection, listPages } from "../src/modules/cms/service.js";
import { saveImage } from "../src/modules/media/service.js";
import { settingsSchema } from "../src/modules/settings/schema.js";
import { getSettings, saveSettings } from "../src/modules/settings/service.js";

const catalogSchema = z.array(
  z.object({
    name: z.string(),
    shortName: z.string(),
    need: z.enum(Need),
    products: z.array(z.object({ title: z.string(), images: z.array(z.string()).min(1) })).min(1),
  }),
);

/** Shown on the home page, by product title. */
const FEATURED = [
  "Faza'il-e-A'maal (Roman Urdu)",
  "Al-Quran Al-Kareem, Luxury Green Edition",
  "Oud Wood Attar",
  "100 Dana Crystal Tasbih, Blue and Amber",
  "Momin Ka Hathyaar (Roman Urdu)",
  "Padded Velvet Prayer Mat, 8 Colours",
  "Damishq Series Knitted Cap",
  "Wedding Gift Hamper, Emerald",
];

const FOOTER = "Islamic books, Quran, attar, tasbih, caps, prayer mats and gifts.";

/** Book covers must not be cut off; photographs may fill their frame. */
const display = (need: Need) => (need === "books" ? "cover" : "photo");

export async function importCatalog(folder: string): Promise<void> {
  const catalog = catalogSchema.parse(JSON.parse(await readFile(join(folder, "catalog.json"), "utf8")));

  /** One media record per picture, found again by its alt text after a run that stopped part way. */
  async function picture(file: string, alt: string): Promise<string> {
    const existing = await prisma.media.findFirst({ where: { alt }, select: { id: true } });
    if (existing) return existing.id;
    return (await saveImage(await readFile(join(folder, "images", basename(file))), alt)).id;
  }

  const categoryIds: string[] = [];
  const productIds = new Map<string, string>();
  const covers = new Map<string, string>();

  for (const [order, category] of catalog.entries()) {
    const slug = slugify(category.name);
    let categoryId = (await prisma.category.findUnique({ where: { slug }, select: { id: true } }))?.id;

    for (const [index, product] of category.products.entries()) {
      const productSlug = slugify(product.title);
      const existing = await prisma.product.findUnique({ where: { slug: productSlug }, select: { id: true } });

      const mediaIds: string[] = [];
      if (!existing || (!categoryId && index === 0)) {
        for (const [n, file] of product.images.entries()) {
          mediaIds.push(await picture(file, n === 0 ? product.title : `${product.title}, photo ${n + 1}`));
        }
        covers.set(product.title, mediaIds[0]!);
      }

      // The category shows its first product's picture, so that one is saved first.
      categoryId ??= (
        await createCategory(
          createCategorySchema.parse({
            name: category.name,
            shortName: category.shortName,
            slug,
            imageId: mediaIds[0],
            imageDisplay: display(category.need),
            order,
          }),
          null,
        )
      ).id;

      const id =
        existing?.id ??
        (
          await createProduct(
            productSchema.parse({
              title: product.title,
              slug: productSlug,
              description: "",
              categoryId,
              active: true,
              featured: FEATURED.includes(product.title),
              tags: [],
              needs: [category.need],
              audiences: [],
              purposes: [],
              images: mediaIds.map((mediaId, position) => ({
                mediaId,
                colourId: null,
                display: display(category.need),
                order: position,
              })),
              variants: [
                {
                  size: null,
                  colourId: null,
                  pricePaise: null,
                  salePricePaise: null,
                  lowStockThreshold: null,
                  active: true,
                },
              ],
            }),
            null,
          )
        ).id;
      productIds.set(product.title, id);
    }
    categoryIds.push(categoryId!);
    logger.info(`${category.name}: ${category.products.length} products`);
  }

  const featured = FEATURED.flatMap((title) => productIds.get(title) ?? []);
  const sections = [
    {
      type: "hero",
      content: {
        headline: [
          { text: "Islamic books,", style: "strong" },
          { text: "attar, tasbih", style: "italic" },
          { text: "and prayer essentials", style: "regular" },
        ],
        text: "Quran and books in Urdu, Roman Urdu, Hindi and English, with caps, prayer mats and gifts.",
        primary: { label: "Shop the collection", href: "/products" },
        secondary: { label: "Explore categories", href: "#categories" },
        rotateMs: 4000,
        slides: featured.slice(0, 5).map((productId) => ({ productId, fit: "contain", backdrop: "#d9cdb8" })),
      },
    },
    {
      type: "category_tiles",
      content: {
        heading: "Shop by category",
        text: "Go straight to what you came for.",
        categoryIds: categoryIds.slice(0, 20),
      },
    },
    { type: "product_row", content: { heading: "Featured products", productIds: featured } },
  ];
  for (const section of sections) {
    const type = section.type as "hero" | "category_tiles" | "product_row";
    if (await prisma.homeSection.count({ where: { type } })) continue;
    await createSection(createSectionSchema.parse(section), null);
  }

  const settings = await getSettings();
  if (!settings.footerBlurb) {
    await saveSettings(settingsSchema.parse({ ...settings, footerBlurb: FOOTER }), null);
  }
  // Creates the content pages, inactive and empty: their words are the owner's to write.
  await listPages();
}

const folder = process.argv[2];
if (!folder) {
  console.error("Usage: npm run catalog:import -- <folder holding catalog.json and images/>");
  process.exitCode = 2;
} else {
  try {
    await importCatalog(resolve(folder));
    logger.info("Catalogue import complete");
  } finally {
    await prisma.$disconnect();
  }
}
