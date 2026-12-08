import { readdir } from "node:fs/promises";
import { basename } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runSeed } from "../prisma/seed/index.js";
import { env } from "../src/config/env.js";
import { prisma } from "../src/lib/prisma.js";
import { resolveHome } from "../src/modules/cms/home.js";
import { getSettings, saveSettings } from "../src/modules/settings/service.js";
import { resetDb } from "./helpers.js";

/** Every product slug of the old store, in the order of its products array. */
const SLUGS = [
  "rasoolullah-ki-pyari-pyari-sunnaten",
  "maqsad-e-zindagi",
  "maqsad-e-zindagi-illustrated-cover-edition",
  "jadeed-muawin-e-namaz",
  "namaaz-e-mukammal",
  "surah-yaseen-jummah-and-mulk",
  "chahal-hadees-40-selected-hadiths",
  "miftahul-jannah",
  "momin-ka-hathyaar",
  "aaseebi-asraat-se-hifazat-ki-chand-kargar-duain",
  "aap-umra-kaise-karein",
  "deen-ki-baatein",
  "bikhre-moti-volume-1",
  "tohfatunnisa",
  "mastoorat-mein-tableeghi-kaam-ke-ahem-usool",
  "cheh-number-ki-mehnat",
  "malfuzaat-maulana-ilyas",
  "malfoozat-o-iqtibasat-maulana-yusuf",
  "malfoozaat-ijtimaiyat-aur-wahdat-e-kalima",
  "miswak",
  "white-knitted-prayer-cap",
  "ribbed-fabric-prayer-cap",
  "black-stitched-prayer-cap",
  "dana-attar-bottle-100-g",
  "electric-bakhoor-burner",
];

const SECTION_TYPES = [
  "hero",
  "category_tiles",
  "product_row",
  "collection_banner",
  "promo_rows",
  "recommend_teaser",
  "feature_points",
];

const PAGE_SLUGS = ["about", "contact", "faq", "shipping", "returns", "privacy", "terms"];

const FOOTER = "Islamic books, prayer caps, miswak, attar and bakhoor for everyday life.";

/** Seeding converts 25 pictures. */
const TIMEOUT = 60_000;

const uploadedFiles = async () => (await readdir(env.UPLOAD_DIR)).sort();

/** Every row of every table, and every uploaded file. */
async function everything() {
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
    ORDER BY tablename`;
  const rows: Record<string, unknown[]> = {};
  for (const { tablename } of tables) {
    rows[tablename] = await prisma.$queryRawUnsafe(`SELECT * FROM "${tablename}" ORDER BY id`);
  }
  return { rows, files: await uploadedFiles() };
}

const productsInOrder = () =>
  prisma.product.findMany({
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    include: { category: true, variants: true, images: { include: { media: true } } },
  });

const productTitle = async (id: string) => (await prisma.product.findUniqueOrThrow({ where: { id } })).title;

afterAll(() => prisma.$disconnect());

describe("a fresh database seeded twice", () => {
  beforeAll(async () => {
    await resetDb();
    await runSeed();
    await runSeed();
  }, TIMEOUT);

  it("has the five categories under the old store's URLs", async () => {
    const categories = await prisma.category.findMany({
      orderBy: { order: "asc" },
      include: { image: true, _count: { select: { products: true } } },
    });
    expect(
      categories.map((c) => [c.slug, c.name, c.shortName, c.imageDisplay, c.image?.alt ?? null, c._count.products]),
    ).toEqual([
      ["books", "Islamic Books", "Books", "cover", "Rasoolullah ki Pyari Pyari Sunnaten", 19],
      ["caps", "Prayer Caps", "Prayer Caps", "photo", "Ribbed Fabric Prayer Cap", 3],
      ["miswak", "Miswak & Personal Care", "Miswak", "cover", "Miswak", 1],
      ["fragrance", "Attar & Bakhoor", "Attar & Bakhoor", "photo", "Electric Bakhoor Burner", 2],
      ["thobes", "Thobes", "Thobes", "cover", null, 0],
    ]);
    expect(categories.map((c) => c.description)).toEqual([
      "Namaz guides, duas, hadith and bayans, many in Roman Urdu.",
      "Knitted, ribbed and stitched caps for salah and daily wear.",
      "Sealed natural tooth-sticks, a daily sunnah.",
      "Attar in glass and burners for a fragrant home.",
      "",
    ]);
    expect(categories.every((c) => c.active && c.sizeGuide === null)).toBe(true);
  });

  it("has the 25 products in the old order, with their slugs and what the finder uses", async () => {
    const products = await productsInOrder();
    expect(products.map((p) => p.slug)).toEqual(SLUGS);
    // Strictly later each time, so no tie is left to the id.
    const times = products.map((p) => p.createdAt.getTime());
    expect(times.every((time, index) => index === 0 || time > times[index - 1]!)).toBe(true);
    expect(products.filter((p) => p.featured)).toHaveLength(11);

    const attar = products.find((p) => p.slug === "dana-attar-bottle-100-g")!;
    expect(attar).toMatchObject({
      title: "Dana Attar Bottle, 100 g",
      description:
        "Glass bottle with a wood and brass-tone stopper, labelled Dana and packed by Azim & Company. Net weight 100 g.",
      active: true,
      featured: true,
      tags: ["attar", "ittar", "perfume", "fragrance"],
      needs: ["care", "gifts"],
      audiences: ["myself", "family", "someone", "household"],
      purposes: ["gifting", "occasion", "everyday"],
    });
    expect(attar.category.slug).toBe("fragrance");
    expect(products.filter((p) => p.images[0]!.display === "photo").map((p) => p.slug)).toEqual([
      "dana-attar-bottle-100-g",
      "electric-bakhoor-burner",
    ]);
  });

  it("gives each product one untracked variant, and prices only the three with a stated price", async () => {
    const products = await productsInOrder();
    expect(products.every((p) => p.variants.length === 1 && !p.trackStock)).toBe(true);
    const variants = products.map((p) => p.variants[0]!);
    expect(
      variants.every((v) => v.stockOnHand === 0 && v.size === null && v.colourId === null && v.active),
    ).toBe(true);
    expect(variants.every((v) => v.salePricePaise === null)).toBe(true);
    expect(await prisma.stockMovement.count()).toBe(0);

    const priced = products.flatMap((p) => {
      const price = p.variants[0]!.pricePaise;
      return price === null ? [] : [[p.slug, price, p.minPricePaise]];
    });
    expect(priced).toEqual([
      ["namaaz-e-mukammal", 9000, 9000],
      ["surah-yaseen-jummah-and-mulk", 5000, 5000],
      ["chahal-hadees-40-selected-hadiths", 12000, 12000],
    ]);
  });

  it("stores each of the 25 pictures once, named after its product", async () => {
    const media = await prisma.media.findMany();
    expect(media).toHaveLength(25);
    expect(await uploadedFiles()).toEqual(media.map((m) => basename(m.path)).sort());

    const products = await productsInOrder();
    expect(products.every((p) => p.images.length === 1 && p.images[0]!.media.alt === p.title)).toBe(true);
  });

  it("has the old home page: its sections in order, with its words and choices", async () => {
    const sections = await resolveHome();
    expect(sections.map((s) => s.type)).toEqual(SECTION_TYPES);
    expect(await prisma.homeSection.count()).toBe(7);

    const [hero, tiles, row, banner, promos, teaser, points] = sections;
    if (hero?.type !== "hero") throw new Error("hero");
    expect(hero.content.headline).toEqual([
      { text: "Islamic books,", style: "strong" },
      { text: "prayer caps,", style: "italic" },
      { text: "miswak and attar", style: "regular" },
    ]);
    expect(hero.content.text).toBe(
      "Urdu books in Roman script, prayer caps in knit and fabric, sealed miswak and Dana attar.",
    );
    expect(hero.content.primary).toEqual({ label: "Shop the collection", href: "/products" });
    expect(hero.content.secondary).toEqual({ label: "Explore categories", href: "#categories" });
    expect(hero.content.rotateMs).toBe(3000);
    expect(hero.content.products.map((p) => [p.slug, p.fit, p.backdrop])).toEqual([
      ["dana-attar-bottle-100-g", "cover", null],
      ["jadeed-muawin-e-namaz", "contain", "#d9cdb8"],
      ["ribbed-fabric-prayer-cap", "cover", null],
      ["rasoolullah-ki-pyari-pyari-sunnaten", "contain", "#cfd8c8"],
      ["momin-ka-hathyaar", "contain", "#d9cdb8"],
    ]);

    if (tiles?.type !== "category_tiles") throw new Error("category_tiles");
    expect(tiles.content.heading).toBe("Shop by category");
    expect(tiles.content.text).toBe("Go straight to what you came for.");
    expect(tiles.content.categories.map((c) => c.slug)).toEqual(["books", "caps", "miswak", "fragrance"]);

    if (row?.type !== "product_row") throw new Error("product_row");
    expect(row.content.heading).toBe("Featured products");
    expect(row.content.products.map((p) => p.slug)).toEqual([
      "rasoolullah-ki-pyari-pyari-sunnaten",
      "white-knitted-prayer-cap",
      "namaaz-e-mukammal",
      "miswak",
      "chahal-hadees-40-selected-hadiths",
      "dana-attar-bottle-100-g",
      "jadeed-muawin-e-namaz",
      "electric-bakhoor-burner",
    ]);

    if (banner?.type !== "collection_banner") throw new Error("collection_banner");
    expect(banner.content).toMatchObject({
      sectionHeading: "More from the shop",
      heading: "Books",
      text: "Fiqh, hadith, Umrah guidance, books for sisters and primers for young learners.",
      button: { label: "Browse books", href: "/products?category=books" },
    });
    expect(banner.content.media.map((m) => m.alt)).toEqual([
      "Deen ki Baatein",
      "Bikhre Moti, Volume 1",
      "Tohfatunnisa",
      "Aap Umra Kaise Karein?",
      "Miftahul Jannah",
    ]);

    if (promos?.type !== "promo_rows") throw new Error("promo_rows");
    expect(promos.content.rows.map(({ media, ...rest }) => ({ ...rest, picture: media.alt }))).toEqual([
      {
        title: "Everyday personal care",
        text: "Sealed miswak sticks to keep at home, in your bag and by the prayer mat.",
        fit: "contain",
        link: { label: "Shop miswak", href: "/products?category=miswak" },
        picture: "Miswak",
      },
      {
        title: "Namaz guides",
        text: "Namaz guides that walk through the prayer step by step.",
        fit: "contain",
        link: { label: "Shop namaz guides", href: "/products?q=namaz" },
        picture: "Namaaz-e-Mukammal",
      },
      {
        title: "Prayer caps",
        text: "Prayer caps in white knit, ribbed colours and soft black.",
        fit: "cover",
        link: { label: "Shop caps", href: "/products?category=caps" },
        picture: "White Knitted Prayer Cap",
      },
    ]);

    expect(teaser?.content).toEqual({
      heading: "AI product recommendation",
      text: "Not sure where to start? Answer three short questions, starting with what you are looking for.",
    });

    expect(points?.content).toEqual({
      heading: "Finding what you need",
      points: [
        {
          icon: "layout-grid",
          title: "Books, caps, miswak and fragrance",
          text: "Browse each category on its own, or see everything at once.",
        },
        {
          icon: "search",
          title: "Search and filter",
          text: "Look up namaz, dua or topi, sort by name, or narrow by category.",
        },
        {
          icon: "book-open-check",
          title: "Three-question finder",
          text: "Answer three short questions and get matching products, each with a reason.",
        },
      ],
    });
  });

  it("has the seven pages, empty and inactive", async () => {
    const pages = await prisma.page.findMany();
    expect(pages.map((p) => p.slug).sort()).toEqual([...PAGE_SLUGS].sort());
    expect(pages.every((p) => !p.active && p.body === "")).toBe(true);
  });

  it("has the shop's settings, with nothing made up", async () => {
    expect(await getSettings()).toEqual({
      shopName: "Azim & Co.",
      tagline: "Islamic Essentials",
      phone: "+91 70210 87387",
      whatsappNumber: "917021087387",
      address: "",
      openingHours: "",
      footerBlurb: FOOTER,
      defaultLowStockThreshold: 3,
    });
  });
});

describe("running it on a database that is already in use", () => {
  beforeEach(resetDb);

  it(
    "changes nothing once it has finished, whatever the owner has since changed or deleted",
    async () => {
      await runSeed();
      const miswak = await prisma.product.findUniqueOrThrow({ where: { slug: "miswak" } });
      await prisma.product.update({ where: { id: miswak.id }, data: { title: "Miswak (peelu)" } });
      await prisma.product.delete({ where: { slug: "deen-ki-baatein" } });
      await prisma.category.delete({ where: { slug: "thobes" } });
      await prisma.homeSection.deleteMany({ where: { type: "feature_points" } });
      await prisma.page.update({ where: { slug: "about" }, data: { body: "Our shop.", active: true } });
      await saveSettings({ ...(await getSettings()), footerBlurb: "", phone: "123" }, null);
      const before = await everything();

      await runSeed();

      expect(await everything()).toEqual(before);
      expect(await productTitle(miswak.id)).toBe("Miswak (peelu)");
    },
    TIMEOUT,
  );

  it(
    "finishes a run that stopped part way, without duplicating or overwriting",
    async () => {
      await runSeed();
      // As if it had stopped after 22 products.
      await prisma.auditLog.deleteMany({ where: { entity: "Seed" } });
      await prisma.homeSection.deleteMany({ where: { type: { not: "hero" } } });
      await prisma.page.deleteMany();
      await prisma.product.deleteMany({ where: { slug: { in: SLUGS.slice(22) } } });
      const hero = await prisma.homeSection.findFirstOrThrow({ where: { type: "hero" } });
      const kept = await prisma.product.findUniqueOrThrow({ where: { slug: "miswak" } });
      await prisma.product.update({ where: { id: kept.id }, data: { title: "Miswak (peelu)" } });

      await runSeed();

      expect((await productsInOrder()).map((p) => p.slug)).toEqual(SLUGS);
      expect(await productTitle(kept.id)).toBe("Miswak (peelu)");
      expect(await prisma.category.count()).toBe(5);
      expect(await prisma.media.count()).toBe(25);
      expect(await uploadedFiles()).toEqual(
        expect.arrayContaining((await prisma.media.findMany()).map((m) => basename(m.path))),
      );
      expect((await resolveHome()).map((s) => s.type)).toEqual(SECTION_TYPES);
      expect(await prisma.homeSection.findFirstOrThrow({ where: { type: "hero" } })).toMatchObject({ id: hero.id });
      expect(await prisma.page.count()).toBe(7);
    },
    TIMEOUT,
  );

  it(
    "keeps settings the owner saved before seeding",
    async () => {
      const owners = { ...(await getSettings()), phone: "+91 99999 00000", footerBlurb: "Our own words." };
      await saveSettings(owners, null);

      await runSeed();

      expect(await getSettings()).toEqual(owners);
    },
    TIMEOUT,
  );

  it(
    "adds the footer sentence to settings that have none, leaving the rest",
    async () => {
      const owners = { ...(await getSettings()), phone: "+91 99999 00000" };
      await saveSettings(owners, null);

      await runSeed();

      expect(await getSettings()).toEqual({ ...owners, footerBlurb: FOOTER });
    },
    TIMEOUT,
  );
});
