import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { deleteProduct, updateProduct } from "../src/modules/catalog/service.js";
import { resolveHome, type PublicSection } from "../src/modules/cms/home.js";
import { sectionSchema, type SectionContent } from "../src/modules/cms/schema.js";
import { createSection, getPublicPage, listPublicPages, updateSection } from "../src/modules/cms/service.js";
import { defaultThreshold } from "../src/modules/inventory/service.js";
import { deleteMedia } from "../src/modules/media/service.js";
import { getSettings } from "../src/modules/settings/service.js";
import { adminAgent, createCategory, makeProduct, productInput, resetDb, variantInput } from "./helpers.js";
import { overlap } from "./locks.js";

const SECTIONS = "/api/v1/admin/sections";
const PAGES = "/api/v1/admin/pages";
const SETTINGS = "/api/v1/admin/settings";
const SLUGS = ["about", "contact", "faq", "shipping", "returns", "privacy", "terms"];

let admin: Awaited<ReturnType<typeof adminAgent>>;
let u: string;

beforeEach(async () => {
  await resetDb();
  admin = await adminAgent();
  u = admin.userId;
});
afterAll(() => prisma.$disconnect());

let mediaCount = 0;
/** A media record without a file: nothing here reads the file. */
const makeMedia = (alt = "A picture") =>
  prisma.media.create({
    data: { path: `/media/test-${++mediaCount}.webp`, alt, width: 40, height: 20 },
    select: { id: true, path: true, alt: true, width: true, height: true },
  });

const link = (href = "/products") => ({ label: "Shop", href });

const hero = (productIds: string[] = [], overrides: object = {}) => ({
  type: "hero" as const,
  content: {
    headline: [{ text: "Islamic books,", style: "strong" as const }],
    text: "Urdu books in Roman script.",
    primary: link(),
    secondary: link("#categories"),
    rotateMs: 3000,
    slides: productIds.map((productId) => ({ productId, fit: "cover" as const, backdrop: null as string | null })),
    ...overrides,
  },
});
const tiles = (categoryIds: string[] = []) => ({
  type: "category_tiles" as const,
  content: { heading: "Shop by category", text: "Go straight to it.", categoryIds },
});
const row = (productIds: string[] = [], heading = "Featured products") => ({
  type: "product_row" as const,
  content: { heading, productIds },
});
const banner = (mediaIds: string[] = [], button = link()) => ({
  type: "collection_banner" as const,
  content: { sectionHeading: "More from the shop", heading: "Books", text: "Fiqh and hadith.", button, mediaIds },
});
const promoRow = (mediaId: string, title = "Namaz guides") => ({
  title,
  text: "Step by step.",
  mediaId,
  fit: "contain" as const,
  link: link("/products?q=namaz"),
});
const promos = (rows: ReturnType<typeof promoRow>[] = []) => ({ type: "promo_rows" as const, content: { rows } });
const teaser = (heading = "AI product recommendation") => ({
  type: "recommend_teaser" as const,
  content: { heading, text: "Answer three questions." },
});
const points = (count = 1) => ({
  type: "feature_points" as const,
  content: {
    heading: "Finding what you need",
    points: Array.from({ length: count }, () => ({ icon: "search" as const, title: "Search", text: "Look up dua." })),
  },
});

const post = (body: object) => admin.post(SECTIONS).send(body);
async function made(body: object) {
  const res = await post(body);
  expect(res.status, res.text).toBe(201);
  return res.body as { id: string; type: string; content: unknown; order: number; active: boolean };
}
const list = async () => (await admin.get(SECTIONS)).body;

function expectInvalid(res: request.Response, field?: string) {
  expect(res.status, res.text).toBe(400);
  expect(res.body.error.code).toBe("VALIDATION");
  if (field) expect(Object.keys(res.body.error.fields)).toContain(field);
}

/** The only section on the public home page, of the type asked for. */
async function onlySection<T extends PublicSection["type"]>(type: T) {
  const [section, ...rest] = await resolveHome();
  expect(rest).toEqual([]);
  expect(section?.type).toBe(type);
  return section as Extract<PublicSection, { type: T }>;
}

const ids = (items: { id: string }[]) => items.map((item) => item.id);

const auditRows = (entity: string) =>
  prisma.auditLog.findMany({
    where: { entity },
    select: { userId: true, action: true, entityId: true },
    orderBy: { createdAt: "asc" },
  });

describe("admin sections", () => {
  it("saves and reads back each of the seven types", async () => {
    const product = await makeProduct();
    const category = await createCategory("Caps");
    const media = await makeMedia();
    const sections: SectionContent[] = [
      hero([product.id]),
      tiles([category.id]),
      row([product.id]),
      banner([media.id]),
      promos([promoRow(media.id)]),
      teaser(),
      points(),
    ];

    const created = [];
    for (const section of sections) created.push(await made(section));

    expect(created.map(({ type, content, order, active }) => ({ type, content, order, active }))).toEqual(
      sections.map((section, order) => ({ ...section, order, active: true })),
    );
    expect(await list()).toEqual(created);
    expect(await auditRows("HomeSection")).toEqual(
      created.map(({ id }) => ({ userId: u, action: "create", entityId: id })),
    );
  });

  it.each([
    ["an unknown type", { type: "video", content: {} }, "type"],
    ["another type's content", { type: "hero", content: row().content }, "content.headline"],
    ["no content", { type: "product_row" }, "content"],
    [
      "an unknown icon",
      { type: "feature_points", content: { heading: "H", points: [{ icon: "star", title: "T", text: "" }] } },
      "content.points.0.icon",
    ],
    ["a NUL character", row([], "a\u0000b"), "content.heading"],
    ["six banner images", banner(["a", "b", "c", "d", "e", "f"]), "content.mediaIds"],
    ["rotation too fast", hero([], { rotateMs: 1999 }), "content.rotateMs"],
    ["rotation too slow", hero([], { rotateMs: 15001 }), "content.rotateMs"],
    [
      "a short colour",
      hero([], { slides: [{ productId: "x", fit: "cover", backdrop: "#abc" }] }),
      "content.slides.0.backdrop",
    ],
    ["a bad headline style", hero([], { headline: [{ text: "a", style: "bold" }] }), "content.headline.0.style"],
  ])("refuses %s", async (_name, body, field) => {
    expectInvalid(await post(body), field);
    expect(await prisma.homeSection.count()).toBe(0);
  });

  it("defaults rotateMs to 3000 and lower-cases the backdrop", async () => {
    const product = await makeProduct();
    const body = hero([], { slides: [{ productId: product.id, fit: "contain", backdrop: "#D9CDB8" }] });
    // JSON leaves an undefined value out.
    const section = await made({ type: "hero", content: { ...body.content, rotateMs: undefined } });

    expect(section.content).toMatchObject({ rotateMs: 3000, slides: [{ backdrop: "#d9cdb8" }] });
  });

  it("names every id that points at nothing", async () => {
    const product = await makeProduct();
    const media = await makeMedia();

    expectInvalid(await post(hero([product.id, "gone"])), "content.slides.1.productId");
    expectInvalid(await post(row(["gone", product.id])), "content.productIds.0");
    expectInvalid(await post(tiles(["gone"])), "content.categoryIds.0");
    expectInvalid(await post(banner([media.id, "gone"])), "content.mediaIds.1");
    expectInvalid(await post(promos([promoRow("gone")])), "content.rows.0.mediaId");
    expect(await prisma.homeSection.count()).toBe(0);
  });

  it("accepts inactive products and categories: they are only hidden from the public", async () => {
    const product = await makeProduct({ active: false });
    await made(row([product.id]));
  });

  it.each([
    "/",
    "/products?category=books",
    "#categories",
    "https://wa.me/917021087387",
    "tel:+917021087387",
    "mailto:a@b.co",
  ])("accepts the link %s", async (href) => {
    await made(banner([], link(href)));
  });

  it.each([
    "javascript:alert(1)",
    " JavaScript:alert(1)",
    "data:text/html,x",
    "http://example.com",
    "products",
    "",
    // A browser reads each of these as a link to another host.
    "//evil.example",
    " //evil.example",
    "/\\evil.example",
    "/\t/evil.example",
    "/\n/evil.example",
    "/\r/evil.example",
    // No backslash or control character anywhere.
    "/products\\x",
    "https://example.com/a\tb",
    "/a\u007fb",
  ])("refuses the link %j", async (href) => {
    expectInvalid(await post(banner([], link(href))), "content.button.href");
    expectInvalid(await post(hero([], { secondary: link(href) })), "content.secondary.href");
  });

  it("changes content and the active flag separately", async () => {
    const product = await makeProduct();
    const section = await made(row([product.id]));
    const url = `${SECTIONS}/${section.id}`;

    let res = await admin.patch(url).send({ active: false });
    expect(res.status, res.text).toBe(200);
    expect(res.body).toEqual({ ...section, active: false });

    res = await admin.patch(url).send({ content: { heading: "New", productIds: [] } });
    expect(res.status, res.text).toBe(200);
    expect(res.body).toEqual({ ...section, active: false, content: { heading: "New", productIds: [] } });

    // The whole record may be sent back.
    res = await admin.patch(url).send({ ...section, active: true });
    expect(res.status, res.text).toBe(200);
    expect(res.body).toEqual(section);
    expect((await auditRows("HomeSection")).map((r) => r.action)).toEqual(["create", "update", "update", "update"]);
  });

  it("checks new content against the section's own type", async () => {
    const section = await made(row());
    const url = `${SECTIONS}/${section.id}`;

    expectInvalid(await admin.patch(url).send({ content: teaser().content }), "content.productIds");
    expectInvalid(await admin.patch(url).send(teaser()), "type");
    expectInvalid(await admin.patch(url).send({ content: row(["gone"]).content }), "content.productIds.0");
    expectInvalid(await admin.patch(url).send({}));
    expect(await list()).toEqual([section]);
  });

  it("can switch off a section whose product has since been deleted", async () => {
    const product = await makeProduct();
    const section = await made(row([product.id]));
    await deleteProduct(product.id, u);

    const res = await admin.patch(`${SECTIONS}/${section.id}`).send({ active: false });

    expect(res.status, res.text).toBe(200);
  });

  it("deletes", async () => {
    const section = await made(teaser());

    expect((await admin.delete(`${SECTIONS}/${section.id}`)).status).toBe(204);
    expect(await list()).toEqual([]);
    expect((await admin.delete(`${SECTIONS}/${section.id}`)).status).toBe(404);
    expect((await admin.patch(`${SECTIONS}/${section.id}`).send({ active: true })).status).toBe(404);
    expect((await auditRows("HomeSection")).map((r) => r.action)).toEqual(["create", "delete"]);
  });

  it("puts a new section last", async () => {
    const first = await made(teaser("one"));
    await made(teaser("two"));
    await admin.delete(`${SECTIONS}/${first.id}`);

    expect((await made(teaser("three"))).order).toBe(2);
  });

  it("needs a login and the CSRF header", async () => {
    const anonymous = request(createApp());
    for (const url of [SECTIONS, PAGES, SETTINGS]) expect((await anonymous.get(url)).status).toBe(401);
    expect((await anonymous.post(SECTIONS).send(teaser())).status).toBe(401);
    const res = await admin.post(SECTIONS).unset("x-csrf-token").send(teaser());
    expect(res.body.error.code).toBe("CSRF");
  });
});

describe("order", () => {
  const headings = async () =>
    (await resolveHome()).map((section) => (section.content as { heading: string }).heading);

  it("changes the public order", async () => {
    const a = await made(teaser("a"));
    const b = await made(teaser("b"));
    const c = await made(teaser("c"));
    expect(await headings()).toEqual(["a", "b", "c"]);

    const res = await admin.put(`${SECTIONS}/order`).send({ ids: [c.id, a.id, b.id] });

    expect(res.status, res.text).toBe(204);
    expect(await headings()).toEqual(["c", "a", "b"]);
    expect(ids(await list())).toEqual([c.id, a.id, b.id]);
    expect((await auditRows("HomeSection")).at(-1)).toEqual({ userId: u, action: "reorder", entityId: "all" });
  });

  it("needs every section exactly once", async () => {
    const a = await made(teaser("a"));
    const b = await made(teaser("b"));
    for (const sent of [[a.id], [a.id, a.id], [a.id, b.id, "x"], [a.id, "x"]]) {
      expectInvalid(await admin.put(`${SECTIONS}/order`).send({ ids: sent }), "ids");
    }
    expect(await headings()).toEqual(["a", "b"]);
  });
});

describe("resolveHome", () => {
  it("is empty when there are no sections", async () => {
    expect(await resolveHome()).toEqual([]);
  });

  it("leaves inactive sections out", async () => {
    await made({ ...teaser("hidden"), active: false });
    await made(teaser("shown"));

    expect((await onlySection("recommend_teaser")).content.heading).toBe("shown");
  });

  /** Five products: two visible and three that the public may not see. */
  async function mixed() {
    const first = await makeProduct({ title: "First" });
    const inactive = await makeProduct({ title: "Inactive", active: false });
    const noVariant = await makeProduct({ title: "No variant", variants: [variantInput({ active: false })] });
    const hiddenCategory = await createCategory("Hidden");
    const inHidden = await makeProduct({ title: "In hidden category", categoryId: hiddenCategory.id });
    await prisma.category.update({ where: { id: hiddenCategory.id }, data: { active: false } });
    const last = await makeProduct({ title: "Last" });
    return { first, inactive, noVariant, inHidden, last };
  }

  it("drops hidden and deleted products from slides and rows, keeping the chosen order", async () => {
    const { first, inactive, noVariant, inHidden, last } = await mixed();
    const deleted = await makeProduct({ title: "Deleted" });
    const chosen = [last, inactive, deleted, noVariant, inHidden, first].map((p) => p.id);
    const slides = chosen.map((productId, index) => ({ productId, fit: index ? "contain" : "cover", backdrop: null }));
    await made(hero([], { slides }));
    await made(row(chosen));
    await deleteProduct(deleted.id, u);

    const [heroSection, rowSection] = await resolveHome();
    const heroContent = (heroSection as Extract<PublicSection, { type: "hero" }>).content;
    const rowContent = (rowSection as Extract<PublicSection, { type: "product_row" }>).content;

    expect(ids(heroContent.products)).toEqual([last.id, first.id]);
    expect(heroContent.products.map((p) => p.fit)).toEqual(["cover", "contain"]);
    expect(heroContent).not.toHaveProperty("slides");
    expect(ids(rowContent.products)).toEqual([last.id, first.id]);
    expect(rowContent).not.toHaveProperty("productIds");
  });

  it("builds a product card", async () => {
    const category = await createCategory("Caps");
    const [front, back] = [await makeMedia("front"), await makeMedia("back")];
    const product = await makeProduct({
      title: "Cap",
      categoryId: category.id,
      images: [
        { mediaId: back.id, colourId: null, display: "cover", order: 1 },
        { mediaId: front.id, colourId: null, display: "photo", order: 0 },
      ],
      variants: [
        variantInput({ size: "S", pricePaise: null }),
        variantInput({ size: "M", pricePaise: 9000 }),
        variantInput({ size: "L", pricePaise: 12000, salePricePaise: 8000 }),
        variantInput({ size: "XL", pricePaise: 100, active: false }),
      ],
    });
    await made(hero([], { slides: [{ productId: product.id, fit: "contain", backdrop: "#d9cdb8" }] }));

    const { content } = await onlySection("hero");

    expect(content.products).toEqual([
      {
        id: product.id,
        title: "Cap",
        slug: product.slug,
        category: { slug: category.slug, shortName: "Caps" },
        image: { id: expect.any(String), media: front, colourId: null, display: "photo", order: 0 },
        pricePaise: 12000,
        salePricePaise: 8000,
        hasPriceRange: true,
        stock: { state: "untracked", remaining: null },
        fit: "contain",
        backdrop: "#d9cdb8",
      },
    ]);
    expect(content).toMatchObject({ rotateMs: 3000, secondary: link("#categories") });
    expect(JSON.stringify(content)).not.toMatch(/stockOnHand|sku|lowStockThreshold/);
  });

  it("gives no price range for one price, and null prices when nothing is priced", async () => {
    const same = await makeProduct({
      variants: [variantInput({ size: "S", pricePaise: 500 }), variantInput({ size: "M", pricePaise: 500 })],
    });
    const unpriced = await makeProduct({ variants: [variantInput({ pricePaise: null })] });
    await made(row([same.id, unpriced.id]));

    const { content } = await onlySection("product_row");

    expect(content.products).toMatchObject([
      { pricePaise: 500, salePricePaise: null, hasPriceRange: false, image: null },
      { pricePaise: null, salePricePaise: null, hasPriceRange: false },
    ]);
  });

  it("gives stock for the product as a whole, against the shop's default threshold", async () => {
    await getSettings();
    await prisma.setting.update({ where: { id: "shop" }, data: { defaultLowStockThreshold: 5 } });
    const cases = [
      { stock: [0, 0, 9], expected: { state: "sold_out", remaining: null } },
      { stock: [2, 3, 9], expected: { state: "low", remaining: 5 } },
      { stock: [3, 3, 0], expected: { state: "in_stock", remaining: null } },
    ];
    const productIds = [];
    for (const { stock } of cases) {
      // The third variant is inactive, so its stock does not count.
      const product = await makeProduct({
        variants: ["S", "M", "L"].map((size, i) => variantInput({ size, active: i < 2, lowStockThreshold: 100 })),
      });
      await prisma.product.update({ where: { id: product.id }, data: { trackStock: true } });
      for (const [i, variant] of product.variants.entries()) {
        await prisma.variant.update({ where: { id: variant.id }, data: { stockOnHand: stock[i] } });
      }
      productIds.push(product.id);
    }
    await made(row(productIds));

    const { content } = await onlySection("product_row");

    expect(content.products.map((p) => p.stock)).toEqual(cases.map((c) => c.expected));
  });

  it("gives active categories in the chosen order, counting only visible products", async () => {
    const media = await makeMedia();
    const caps = await createCategory("Caps");
    const books = await createCategory("Books");
    const empty = await createCategory("Thobes");
    const hidden = await createCategory("Hidden");
    await prisma.category.update({ where: { id: hidden.id }, data: { active: false } });
    await prisma.category.update({ where: { id: caps.id }, data: { imageId: media.id } });
    await makeProduct({ categoryId: books.id });
    await makeProduct({ categoryId: books.id });
    await makeProduct({ categoryId: books.id, active: false });
    await makeProduct({ categoryId: books.id, variants: [variantInput({ active: false })] });
    await made(tiles([empty.id, hidden.id, books.id, caps.id]));

    const { content } = await onlySection("category_tiles");

    expect(content.categories.map((c) => [c.id, c.productCount])).toEqual([
      [empty.id, 0],
      [books.id, 2],
      [caps.id, 0],
    ]);
    expect(content.categories[2]).toEqual({
      id: caps.id,
      name: "Caps",
      shortName: "Caps",
      slug: caps.slug,
      description: "",
      image: media,
      imageDisplay: "cover",
      order: 0,
      active: true,
      sizeGuide: null,
      productCount: 0,
    });
    expect(content).not.toHaveProperty("categoryIds");
  });

  it("gives banner and promo images in the chosen order", async () => {
    const [a, b] = [await makeMedia("a"), await makeMedia("b")];
    await made(banner([b.id, a.id]));
    await made(promos([promoRow(b.id, "second picture"), promoRow(a.id, "first picture")]));

    const [first, second] = await resolveHome();
    const bannerContent = (first as Extract<PublicSection, { type: "collection_banner" }>).content;
    const promoContent = (second as Extract<PublicSection, { type: "promo_rows" }>).content;

    expect(bannerContent.media).toEqual([b, a]);
    expect(bannerContent).not.toHaveProperty("mediaIds");
    expect(promoContent.rows.map((r) => [r.title, r.media])).toEqual([
      ["second picture", b],
      ["first picture", a],
    ]);
    expect(promoContent.rows[0]).not.toHaveProperty("mediaId");
  });

  it("omits a section with nothing left to show", async () => {
    const inactive = await makeProduct({ active: false });
    const category = await createCategory("Hidden");
    await prisma.category.update({ where: { id: category.id }, data: { active: false } });
    for (const section of [
      hero([inactive.id]),
      hero(),
      tiles([category.id]),
      tiles(),
      row([inactive.id]),
      row(),
      promos(),
      points(0),
    ]) {
      await made(section);
    }
    await made(teaser("still here"));
    await made(banner());

    expect((await resolveHome()).map((s) => s.type)).toEqual(["recommend_teaser", "collection_banner"]);
  });

  it("follows the product: hidden after it is switched off", async () => {
    const product = await makeProduct();
    await made(row([product.id]));
    expect(await resolveHome()).toHaveLength(1);

    const variants = [variantInput({ id: product.variants[0]!.id })];
    const change = productInput(product.categoryId, { active: false, variants });
    await updateProduct(product.id, { ...change, version: 1 }, u);

    expect(await resolveHome()).toEqual([]);
  });
});

describe("media named by sections", () => {
  const fulfilled = { status: "fulfilled" };
  const failed = (code: string) => ({ status: "rejected", reason: { code } });

  it("cannot be deleted", async () => {
    const [a, b] = [await makeMedia(), await makeMedia()];
    await made(banner([a.id]));
    await made(promos([promoRow(b.id)]));

    for (const { id } of [a, b]) {
      expect((await admin.delete(`/api/v1/admin/media/${id}`)).body.error.code).toBe("IN_USE");
    }
  });

  it("stays when a delete overlaps a save that names it", async () => {
    const media = await makeMedia();
    const input = sectionSchema.parse(banner([media.id]));

    const [save, deletion] = await overlap(
      () => createSection({ ...input, active: true }, u),
      () => deleteMedia(media.id, u),
    );

    expect(save).toMatchObject(fulfilled);
    expect(deletion).toMatchObject(failed("IN_USE"));
    expect(await prisma.media.count()).toBe(1);
  });

  it("stays when a delete overlaps an edit that adds it", async () => {
    const media = await makeMedia();
    const section = await made(promos());

    const [save, deletion] = await overlap(
      () => updateSection(section.id, { content: promos([promoRow(media.id)]).content }, u),
      () => deleteMedia(media.id, u),
    );

    expect(save).toMatchObject(fulfilled);
    expect(deletion).toMatchObject(failed("IN_USE"));
  });

  it("cannot be named by a save that overlaps its deletion", async () => {
    const media = await makeMedia();
    const input = sectionSchema.parse(banner([media.id]));

    const [deletion, save] = await overlap(
      () => deleteMedia(media.id, u),
      () => createSection({ ...input, active: true }, u),
    );

    expect(deletion).toMatchObject(fulfilled);
    expect(save).toMatchObject(failed("VALIDATION"));
    expect(await prisma.homeSection.count()).toBe(0);
  });
});

describe("pages", () => {
  const put = (slug: string, body: object) => admin.put(`${PAGES}/${slug}`).send(body);
  const page = { title: "About us", body: "# Hello", active: true };

  it("always lists the seven, creating the missing ones inactive and empty", async () => {
    await put("faq", { title: "Questions", body: "Q", active: true });

    const res = await admin.get(PAGES);

    expect(res.status, res.text).toBe(200);
    expect(res.body.map((p: { slug: string }) => p.slug)).toEqual(SLUGS);
    expect(res.body[0]).toEqual({ slug: "about", title: "About", body: "", active: false });
    expect(res.body[2]).toEqual({ slug: "faq", title: "Questions", body: "Q", active: true });
    await admin.get(PAGES);
    expect(await prisma.page.count()).toBe(7);
  });

  it("copes with two first listings at once", async () => {
    const both = await Promise.all([admin.get(PAGES), admin.get(PAGES)]);
    expect(both.map((res) => res.status)).toEqual([200, 200]);
    expect(await prisma.page.count()).toBe(7);
  });

  it("saves a page that does not exist yet, keeping the Markdown as typed", async () => {
    const body = "    code\n\n- item\n";
    const res = await put("about", { ...page, body });

    expect(res.status, res.text).toBe(200);
    expect(res.body).toEqual({ slug: "about", title: "About us", body, active: true });
    const { id } = await prisma.page.findUniqueOrThrow({ where: { slug: "about" } });
    expect(await auditRows("Page")).toEqual([{ userId: u, action: "update", entityId: id }]);
  });

  it.each(["", "  \n "])("refuses an active page with the body %j", async (body) => {
    expectInvalid(await put("about", { ...page, body }), "body");
    expect(await prisma.page.count()).toBe(0);
    expect((await put("about", { ...page, body, active: false })).status).toBe(200);
  });

  it("needs a title", async () => {
    expectInvalid(await put("about", { ...page, title: " " }), "title");
  });

  it("knows no other slugs", async () => {
    const res = await put("careers", page);
    expect(res.status, res.text).toBe(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
    await expect(getPublicPage("careers")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await prisma.page.count()).toBe(0);
  });

  it("shows the public only active pages", async () => {
    await expect(getPublicPage("about")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await put("terms", { title: "Terms", body: "T", active: true });
    await put("about", page);
    await put("faq", { title: "FAQ", body: "draft", active: false });

    await expect(getPublicPage("faq")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await getPublicPage("about")).toEqual({ slug: "about", ...page });
    expect(await listPublicPages()).toEqual([
      { slug: "about", title: "About us" },
      { slug: "terms", title: "Terms" },
    ]);
  });
});

describe("settings", () => {
  const defaults = {
    shopName: "Azim & Co.",
    tagline: "Islamic Essentials",
    phone: "+91 70210 87387",
    whatsappNumber: "917021087387",
    address: "",
    openingHours: "",
    footerBlurb: "",
    defaultLowStockThreshold: 3,
  };
  const put = (changes: object) => admin.put(SETTINGS).send({ ...defaults, ...changes });

  it("starts with the defaults", async () => {
    const res = await admin.get(SETTINGS);

    expect(res.status, res.text).toBe(200);
    expect(res.body).toEqual(defaults);
    expect(await prisma.setting.count()).toBe(1);
  });

  it("copes with two first reads at once", async () => {
    expect(await Promise.all([getSettings(), getSettings()])).toEqual([defaults, defaults]);
  });

  it("stores the WhatsApp number as digits only", async () => {
    const res = await put({ whatsappNumber: "+91 70210 87387" });

    expect(res.status, res.text).toBe(200);
    expect(res.body.whatsappNumber).toBe("917021087387");
    expect((await prisma.setting.findUniqueOrThrow({ where: { id: "shop" } })).whatsappNumber).toBe("917021087387");
    expect((await put({ whatsappNumber: "(+91) 70210-87387" })).body.whatsappNumber).toBe("917021087387");
    expect((await auditRows("Setting"))[0]).toEqual({ userId: u, action: "update", entityId: "shop" });
  });

  it.each([
    ["70210 87387", "917021087387"],
    ["07021087387", "917021087387"],
    ["070210-87387", "917021087387"],
    // Ten digits are an Indian mobile number even when they begin like the country code.
    ["9170210873", "919170210873"],
    // Longer numbers already carry a country code.
    ["+44 7911 123456", "447911123456"],
    // 00 is the international dialling prefix: the country code follows it.
    ["0091 70210 87387", "917021087387"],
    ["+0091-70210-87387", "917021087387"],
    ["00 44 7911 123456", "447911123456"],
    // Even ten digits after it are complete, and get no 91.
    ["00 65 9123 4567", "6591234567"],
  ])("stores the WhatsApp number %j as %s", async (whatsappNumber, stored) => {
    const res = await put({ whatsappNumber });

    expect(res.status, res.text).toBe(200);
    expect(res.body.whatsappNumber).toBe(stored);
  });

  it.each([
    "702108738",
    "+91 70210",
    "",
    "call 917021087387",
    "1234567890123456",
    // Ten digits from 0 are neither a mobile number nor one with its trunk 0.
    "0702108738",
    "07021 08738",
    // Too short once the 00 is dropped.
    "00702108738",
    "0091 70210",
  ])(
    "refuses the WhatsApp number %j",
    async (whatsappNumber) => {
      expectInvalid(await put({ whatsappNumber }), "whatsappNumber");
    },
  );

  it("saves every field, and the new threshold is used", async () => {
    const changed = {
      shopName: "Azim",
      tagline: "",
      phone: "",
      whatsappNumber: "919876543210",
      address: "1 Road\nMumbai",
      openingHours: "10 to 8",
      footerBlurb: "Books and caps.",
      defaultLowStockThreshold: 7,
    };

    expect((await put(changed)).body).toEqual(changed);
    expect((await admin.get(SETTINGS)).body).toEqual(changed);
    expect(await defaultThreshold()).toBe(7);
  });

  it.each([
    ["shopName", " "],
    ["defaultLowStockThreshold", -1],
    ["defaultLowStockThreshold", 1.5],
    ["footerBlurb", "a\u0000"],
    ["address", undefined],
  ])("refuses a bad %s", async (field, value) => {
    expectInvalid(await put({ [field]: value }), field);
  });
});
