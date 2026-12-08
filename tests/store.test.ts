import type { Server } from "node:http";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { prisma } from "../src/lib/prisma.js";
import { createColour } from "../src/modules/catalog/service.js";
import { createSection, savePage } from "../src/modules/cms/service.js";
import { createCategory, makeProduct, PASSWORD, resetDb, variantInput } from "./helpers.js";

const STORE = "/api/v1/store";
const app = createApp();

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

// The app of this file counts every request, so each one arrives from an address of its own.
let client = 0;
const get = (path: string) =>
  request(app)
    .get(`${STORE}${path}`)
    .set("x-forwarded-for", `198.51.${Math.floor(++client / 250)}.${client % 250}`);

async function ok(path: string) {
  const res = await get(path);
  expect(res.status, `${path}: ${res.text}`).toBe(200);
  return res.body;
}

const titles = (items: { title: string }[]) => items.map((item) => item.title);
const listed = async (query = "") => titles((await ok(`/products${query}`)).items);

/** Turns tracking on and puts the quantities on the variants, in the order they were created. */
async function stock(productId: string, ...quantities: number[]) {
  await prisma.product.update({ where: { id: productId }, data: { trackStock: true } });
  const variants = await prisma.variant.findMany({
    where: { productId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  for (const [index, stockOnHand] of quantities.entries()) {
    await prisma.variant.update({ where: { id: variants[index]!.id }, data: { stockOnHand } });
  }
}

const makeMedia = (name: string) =>
  prisma.media.create({ data: { path: `/media/${name}.webp`, alt: name, width: 40, height: 20 } });

/** A little of everything, so every route has something to say. */
async function seedShop() {
  const sizeGuide = { columns: ["Size"], rows: [["M"]] };
  const category = await createCategory("Caps");
  await prisma.category.update({ where: { id: category.id }, data: { sizeGuide } });
  const colour = await createColour({ name: "Black", hex: "#000000" }, null);
  const media = await makeMedia("cap");
  const variant = variantInput({ size: "M", colourId: colour.id, sku: "SECRET-SKU-1", lowStockThreshold: 7 });
  const product = await makeProduct({
    title: "Prayer Cap",
    categoryId: category.id,
    needs: ["clothing"],
    audiences: ["myself"],
    purposes: ["worship"],
    featured: true,
    images: [{ mediaId: media.id, colourId: colour.id, display: "photo", order: 0 }],
    variants: [variant],
  });
  const other = await makeProduct({ title: "Second Cap", categoryId: category.id });
  await stock(product.id, 5);
  const row = { type: "product_row" as const, content: { heading: "Row", productIds: [product.id] } };
  await createSection({ ...row, active: true }, null);
  await createSection(
    { type: "category_tiles", content: { heading: "Tiles", text: "", categoryIds: [category.id] }, active: true },
    null,
  );
  await savePage("about", { title: "About us", body: "Words", active: true }, null);
  await savePage("terms", { title: "Terms", body: "", active: false }, null);
  return { category, colour, media, product, other, sizeGuide };
}

const everyGet = (productSlug: string, categorySlug: string) => [
  "/settings",
  "/home",
  "/categories",
  `/categories/${categorySlug}`,
  "/colours",
  `/colours?category=${categorySlug}`,
  "/sizes",
  `/sizes?category=${categorySlug}`,
  "/products",
  `/products/${productSlug}`,
  `/products/${productSlug}/related`,
  "/recommendation-pool",
  "/pages",
  "/pages/about",
  "/cart",
  "/sitemap",
];

describe("what the public may learn", () => {
  it("never names a SKU, a stock quantity or a threshold", async () => {
    const { product, category } = await seedShop();
    const cartRes = await request(app)
      .put(`${STORE}/cart/lines/${product.variants[0]!.id}`)
      .set("origin", env.ALLOWED_ORIGINS[0]!)
      .send({ quantity: 1 });
    expect(cartRes.status, cartRes.text).toBe(200);
    const cookie = cartRes.headers["set-cookie"]![0]!.split(";")[0]!;

    const texts = [cartRes.text, (await get("/cart").set("cookie", cookie)).text];
    for (const path of everyGet(product.slug, category.slug)) {
      const res = await get(path);
      expect(res.status, `${path}: ${res.text}`).toBe(200);
      texts.push(res.text);
    }

    for (const text of texts) {
      expect(text).not.toMatch(/stockOnHand|lowStockThreshold|hasHistory|SECRET-SKU/i);
      expect(text).not.toContain('"sku"');
      expect(text).not.toContain('"version"');
    }
  });

  it("neither creates a row nor sets a cookie on any GET", async () => {
    const product = await makeProduct();
    const category = await prisma.category.findFirstOrThrow();
    await savePage("about", { title: "About us", body: "Words", active: true }, null);
    const count = () =>
      Promise.all([prisma.cart.count(), prisma.setting.count(), prisma.page.count(), prisma.auditLog.count()]);
    const before = await count();

    for (const path of everyGet(product.slug, category.slug)) {
      const res = await get(path).set("cookie", "azim_cart=made-up");
      expect(res.status, `${path}: ${res.text}`).toBe(200);
      expect(res.headers["set-cookie"], path).toBeUndefined();
    }

    expect(await count()).toEqual(before);
  });

  it("gives the settings without the threshold", async () => {
    expect(await ok("/settings")).toEqual({
      shopName: "Azim & Co.",
      tagline: "Islamic Essentials",
      phone: "+91 70210 87387",
      whatsappNumber: "917021087387",
      address: "",
      openingHours: "",
      footerBlurb: "",
    });
  });

  // The shop's default threshold is 3. Each variant is given as [its own threshold, units on hand].
  it.each<[string, [number | null, number][], { state: string; remaining: number | null }]>([
    ["one variant above its own lower threshold", [[1, 3]], { state: "in_stock", remaining: null }],
    [
      "such a variant beside a low one",
      [
        [0, 2],
        [null, 1],
      ],
      { state: "in_stock", remaining: null },
    ],
    [
      "such a variant beside a sold-out one",
      [
        [1, 2],
        [null, 0],
      ],
      { state: "in_stock", remaining: null },
    ],
    [
      "only low and sold-out variants",
      [
        [null, 1],
        [5, 2],
        [1, 0],
      ],
      { state: "low", remaining: 3 },
    ],
    [
      "low variants that add up to more than the default",
      [
        [null, 2],
        [null, 2],
      ],
      { state: "in_stock", remaining: null },
    ],
    [
      "nothing left",
      [
        [1, 0],
        [null, 0],
      ],
      { state: "sold_out", remaining: null },
    ],
  ])("gives no quantity away through the product: %s", async (_name, variants, expected) => {
    const product = await makeProduct({
      variants: variants.map(([lowStockThreshold], i) => variantInput({ size: `s${i}`, lowStockThreshold })),
    });
    await stock(product.id, ...variants.map(([, onHand]) => onHand));

    expect((await ok("/products")).items[0].stock).toEqual(expected);
    expect((await ok(`/products/${product.slug}`)).stock).toEqual(expected);
  });

  it("says only in_stock above the threshold, and counts what is left below it", async () => {
    const product = await makeProduct({
      variants: [variantInput({ size: "S" }), variantInput({ size: "M", lowStockThreshold: 10 })],
    });
    await stock(product.id, 50, 8);

    const detail = await ok(`/products/${product.slug}`);

    expect(detail.variants.map((variant: { stock: unknown }) => variant.stock)).toEqual([
      { state: "in_stock", remaining: null },
      { state: "low", remaining: 8 },
    ]);
    expect(detail.stock).toEqual({ state: "in_stock", remaining: null });
    expect((await ok("/products")).items[0].stock).toEqual({ state: "in_stock", remaining: null });
  });
});

describe("GET /store/products/:slug", () => {
  it("lists the variants in the shop's order, not the order they were added in", async () => {
    const product = await makeProduct({ variants: [variantInput({ size: "L" }), variantInput({ size: "S" })] });
    const [large, small] = product.variants.map((variant) => variant.id) as [string, string];
    await prisma.variant.update({ where: { id: large }, data: { order: 1 } });
    await prisma.variant.update({ where: { id: small }, data: { order: 0 } });

    const detail = await ok(`/products/${product.slug}`);

    expect(detail.variants.map((variant: { size: string }) => variant.size)).toEqual(["S", "L"]);
  });

  it("is the PublicProduct of the contract", async () => {
    const { product, colour, media, category, sizeGuide } = await seedShop();

    expect(await ok(`/products/${product.slug}`)).toEqual({
      id: product.id,
      title: "Prayer Cap",
      slug: product.slug,
      category: { slug: category.slug, shortName: "Caps" },
      stock: { state: "in_stock", remaining: null },
      description: "",
      images: [
        {
          id: product.images[0]!.id,
          media: { id: media.id, path: media.path, alt: "cap", width: 40, height: 20 },
          colourId: colour.id,
          display: "photo",
          order: 0,
        },
      ],
      variants: [
        {
          id: product.variants[0]!.id,
          size: "M",
          colour: { id: colour.id, name: "Black", hex: "#000000" },
          pricePaise: 10000,
          salePricePaise: null,
          stock: { state: "low", remaining: 5 },
        },
      ],
      sizeGuide,
    });
  });

  it.each(["unknown", "a%00b", "x".repeat(200)])("answers a bad slug %s without failing", async (slug) => {
    const res = await get(`/products/${slug}`);
    expect([400, 404]).toContain(res.status);
  });
});

describe("hidden products", () => {
  it("are absent from the list, the detail, related, the pool, home and the sitemap", async () => {
    const category = await createCategory("Books");
    const hiddenCategory = await createCategory("Secret");
    const shown = await makeProduct({
      title: "Shown",
      categoryId: category.id,
      variants: [variantInput({ size: "S" }), variantInput({ size: "XXL", active: false, pricePaise: 100 })],
    });
    const hidden = [
      await makeProduct({ title: "Off", categoryId: category.id, active: false }),
      await makeProduct({ title: "No variant", categoryId: category.id, variants: [variantInput({ active: false })] }),
      await makeProduct({
        title: "Off category",
        categoryId: hiddenCategory.id,
        variants: [variantInput({ size: "ZZ" })],
      }),
    ];
    await prisma.category.update({ where: { id: hiddenCategory.id }, data: { active: false } });

    expect(await listed()).toEqual(["Shown"]);
    expect((await ok("/products")).total).toBe(1);
    expect(titles(await ok("/recommendation-pool"))).toEqual(["Shown"]);
    expect(titles(await ok(`/products/${shown.slug}/related`))).toEqual([]);
    expect((await ok(`/products/${shown.slug}`)).variants).toHaveLength(1);
    expect(await listed("?size=XXL")).toEqual([]);
    expect(await listed("?maxPrice=100")).toEqual([]);
    expect(await ok("/sizes")).toEqual(["S"]);
    expect((await ok("/sitemap")).products).toEqual([shown.slug]);
    expect((await ok("/sitemap")).categories).toEqual([category.slug]);
    for (const product of hidden) {
      expect((await get(`/products/${product.slug}`)).status, product.title).toBe(404);
      expect((await get(`/products/${product.slug}/related`)).status, product.title).toBe(404);
    }
    expect((await get(`/categories/${hiddenCategory.slug}`)).status).toBe(404);
    expect((await ok("/categories")).map((row: { name: string }) => row.name)).toEqual(["Books"]);
  });
});

describe("search", () => {
  beforeEach(async () => {
    const books = await createCategory("Islamic Books");
    await makeProduct({ title: "Namaz Guide", categoryId: books.id });
    await makeProduct({ title: "Salah", description: "A guide to namaz", categoryId: books.id });
    await makeProduct({ title: "Handbook", tags: ["NamazTime", "Study-Guide"] });
    await makeProduct({ title: "Namaz Mat" });
    await makeProduct({ title: "100% Pure_Attar", tags: ["50%"] });
  });

  it("needs every word, across title, description and tags", async () => {
    expect(await listed("?q=namaz%20guide&sort=az")).toEqual(["Handbook", "Namaz Guide", "Salah"]);
    expect(await listed("?q=GUIDE+Namaz&sort=az")).toEqual(["Handbook", "Namaz Guide", "Salah"]);
  });

  it("looks in the category name", async () => {
    expect(await listed("?q=islamic%20namaz&sort=az")).toEqual(["Namaz Guide", "Salah"]);
  });

  it.each([
    ["%", ["100% Pure_Attar"]],
    ["_", ["100% Pure_Attar"]],
    ["50%", ["100% Pure_Attar"]],
    ["\\", []],
    ["' OR 1=1--", []],
  ])("takes %s literally", async (q, expected) => {
    expect(await listed(`?q=${encodeURIComponent(q)}`)).toEqual(expected);
  });

  it("ignores an empty search", async () => {
    expect(await listed("?q=%20%20")).toHaveLength(5);
  });

  it("copes with very many words", async () => {
    const words = Array.from({ length: 40 }, (_, i) => `w${i}`).join("+");
    expect(await listed(`?q=${words}`)).toEqual([]);
  });
});

describe("filters", () => {
  let black: string;
  let white: string;
  let caps: string;

  beforeEach(async () => {
    black = (await createColour({ name: "Black", hex: "#000000" }, null)).id;
    white = (await createColour({ name: "White", hex: "#ffffff" }, null)).id;
    const category = await createCategory("Caps");
    caps = category.slug;
    const cap = await makeProduct({
      title: "Cap",
      categoryId: category.id,
      variants: [
        variantInput({ size: "M", colourId: black, pricePaise: 20000, salePricePaise: 15000 }),
        variantInput({ size: "L", colourId: white, pricePaise: 30000 }),
      ],
    });
    // M black is sold out, L white is not.
    await stock(cap.id, 0, 4);
    const gone = await makeProduct({ title: "Gone", variants: [variantInput({ size: "S", colourId: black })] });
    await stock(gone.id, 0);
    await makeProduct({ title: "Untracked", variants: [variantInput({ pricePaise: null })] });
  });

  it.each<[string, () => string, string[]]>([
    ["category", () => `category=${caps}`, ["Cap"]],
    ["unknown category", () => "category=nothing", []],
    ["size", () => "size=M", ["Cap"]],
    ["colour", () => `colour=${black}`, ["Cap", "Gone"]],
    ["size and colour on one variant", () => `size=M&colour=${white}`, []],
    ["minPrice on the effective price", () => "minPrice=15001", ["Cap"]],
    ["a sale price in range", () => "minPrice=15000&maxPrice=15000", ["Cap"]],
    ["the full price of a variant on sale", () => "minPrice=20000&maxPrice=20000", []],
    ["maxPrice", () => "maxPrice=10000", ["Gone"]],
    ["availability, untracked included", () => "availability=in_stock", ["Cap", "Untracked"]],
    ["availability of the chosen size", () => "availability=in_stock&size=M", []],
    ["availability of the chosen colour", () => `availability=in_stock&colour=${white}`, ["Cap"]],
    [
      "no value at all",
      () => "category=&size=&colour=&minPrice=&maxPrice=&availability=&sort=&q=",
      ["Cap", "Gone", "Untracked"],
    ],
  ])("by %s", async (_name, query, expected) => {
    expect((await listed(`?${query()}`)).sort()).toEqual(expected);
  });

  it("lists the colours and sizes in use, for all or one category", async () => {
    await createColour({ name: "Unused", hex: "#123456" }, null);

    expect((await ok("/colours")).map((row: { name: string }) => row.name)).toEqual(["Black", "White"]);
    expect(await ok("/sizes")).toEqual(["S", "M", "L"]);
    expect(await ok(`/sizes?category=${caps}`)).toEqual(["M", "L"]);
    expect(await ok("/colours?category=nothing")).toEqual([]);
  });
});

describe("hostile query strings", () => {
  it.each([
    "minPrice=-1",
    "minPrice=abc",
    "minPrice=1e3",
    "maxPrice=99999999999",
    "sort=price",
    "availability=all",
    "page=0",
    "page=1000001",
    "pageSize=101",
    "q=a&q=b",
    "q=a%00",
    "size=%00",
    "colour=%00",
    "category=a&category=b",
    `q=${"x".repeat(201)}`,
  ])("refuses %s", async (query) => {
    const res = await get(`/products?${query}`);
    expect(res.status, res.text).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION");
  });
});

describe("sorting and paging", () => {
  beforeEach(async () => {
    const priced = (title: string, pricePaise: number | null, featured = false) =>
      makeProduct({ title, featured, variants: [variantInput({ pricePaise })] });
    await priced("Bravo", 300);
    await priced("Delta", null, true);
    await priced("Alpha", 200);
    await priced("Charlie", 100, true);
    await priced("Echo", null);
  });

  it.each([
    ["", ["Delta", "Charlie", "Bravo", "Alpha", "Echo"]],
    ["?sort=featured", ["Delta", "Charlie", "Bravo", "Alpha", "Echo"]],
    ["?sort=az", ["Alpha", "Bravo", "Charlie", "Delta", "Echo"]],
    ["?sort=za", ["Echo", "Delta", "Charlie", "Bravo", "Alpha"]],
    ["?sort=price_asc", ["Charlie", "Alpha", "Bravo", "Delta", "Echo"]],
    ["?sort=price_desc", ["Bravo", "Alpha", "Charlie", "Delta", "Echo"]],
  ])("orders %s", async (query, expected) => {
    expect(await listed(query)).toEqual(expected);
  });

  it("pages by 24, at most 100", async () => {
    expect(await ok("/products")).toMatchObject({ page: 1, pageSize: 24, total: 5 });
    const second = await ok("/products?sort=az&pageSize=2&page=2");
    expect(second).toMatchObject({ page: 2, pageSize: 2, total: 5 });
    expect(titles(second.items)).toEqual(["Charlie", "Delta"]);
    expect((await get("/products?pageSize=100")).status).toBe(200);
  });
});

describe("related and recommendations", () => {
  it("ranks by category, then shared tags and needs, and gives at most 4", async () => {
    const books = await createCategory("Books");
    const base = await makeProduct({ title: "Base", categoryId: books.id, tags: ["dua", "namaz"], needs: ["books"] });
    await makeProduct({ title: "Nothing in common" });
    await makeProduct({ title: "One tag", tags: ["dua"] });
    await makeProduct({ title: "Same category", categoryId: books.id });
    await makeProduct({ title: "Tags and need", tags: ["dua", "namaz"], needs: ["books"] });
    await makeProduct({ title: "Nothing either" });

    expect(titles(await ok(`/products/${base.slug}/related`))).toEqual([
      "Same category",
      "Tags and need",
      "One tag",
      "Nothing in common",
    ]);
  });

  it("adds what the quiz scores to each card in the pool", async () => {
    const { product } = await seedShop();

    const [first, second] = await ok("/recommendation-pool");

    expect(first).toMatchObject({
      id: product.id,
      needs: ["clothing"],
      audiences: ["myself"],
      purposes: ["worship"],
      featured: true,
      stock: { state: "in_stock", remaining: null },
      pricePaise: 10000,
    });
    expect(second).toMatchObject({ title: "Second Cap", featured: false, needs: [] });
  });
});

describe("categories, pages, home and sitemap", () => {
  it("serves them as the contract describes", async () => {
    const { category, product, other } = await seedShop();

    const categories = await ok("/categories");
    expect(categories).toEqual([expect.objectContaining({ id: category.id, productCount: 2 })]);
    expect(await ok(`/categories/${category.slug}`)).toEqual(categories[0]);
    const home = await ok("/home");
    expect(home.map((section: { type: string }) => section.type)).toEqual(["product_row", "category_tiles"]);
    expect(titles(home[0].content.products)).toEqual(["Prayer Cap"]);
    expect(await ok("/pages")).toEqual([{ slug: "about", title: "About us" }]);
    expect(await ok("/pages/about")).toEqual({ slug: "about", title: "About us", body: "Words", active: true });
    expect((await get("/pages/terms")).status).toBe(404);
    expect((await get("/pages/nothing")).status).toBe(404);
    expect(await ok("/sitemap")).toEqual({
      products: [product.slug, other.slug],
      categories: [category.slug],
      pages: ["about"],
    });
  });
});

describe("rate limit", () => {
  let server: Server;
  const LIMIT = 300;

  beforeEach(() => {
    server = createApp().listen(0);
  });
  afterEach(() => new Promise((done) => server.close(done)));

  // A path that reads nothing, so hundreds of requests stay quick; the limit counts it all the same.
  const hit = (forwardedFor: string, headers: Record<string, string> = {}) =>
    request(server)
      .get(`${STORE}/nothing`)
      .set({ "x-forwarded-for": forwardedFor, ...headers });

  async function exhaust(forwardedFor: string) {
    for (let sent = 0; sent < LIMIT; sent += 50) {
      const batch = await Promise.all(Array.from({ length: 50 }, () => hit(forwardedFor)));
      expect(batch.map((res) => res.status)).toEqual(Array(50).fill(404));
    }
  }

  it("allows 300 a minute to each client the trusted proxy names", async () => {
    await exhaust("203.0.113.1");

    const refused = await hit("203.0.113.1");
    expect(refused.status).toBe(429);
    expect(refused.body.error.code).toBe("RATE_LIMITED");
    expect((await hit("203.0.113.2")).status).toBe(404);
    // What a client claims, in front of the address the proxy added, changes nothing.
    expect((await hit("192.0.2.99, 203.0.113.1")).status).toBe(429);
    expect((await hit("203.0.113.1, 10.0.0.5")).status).toBe(429);
  });

  it("lets the internal key through and nothing else", async () => {
    await exhaust("203.0.113.1");
    const key = env.INTERNAL_API_KEY!;

    expect((await hit("203.0.113.1", { "x-internal-key": key })).status).toBe(404);
    expect((await hit("203.0.113.1", { "x-internal-key": `${key}x` })).status).toBe(429);
    expect((await hit("203.0.113.1", { "x-internal-key": key.slice(0, -1) })).status).toBe(429);

    // It does not open the admin, skip the Origin check or lift the login limit.
    const admin = await request(server).get("/api/v1/admin/settings").set("x-internal-key", key);
    expect(admin.status).toBe(401);
    const write = await request(server)
      .put(`${STORE}/cart/lines/anything`)
      .set("x-internal-key", key)
      .send({ quantity: 1 });
    expect(write.status).toBe(403);
    const login = () =>
      request(server)
        .post("/api/v1/admin/auth/login")
        .set("x-internal-key", key)
        .send({ email: "nobody@example.com", password: PASSWORD });
    for (let attempt = 0; attempt < 10; attempt++) expect((await login()).status).toBe(401);
    expect((await login()).status).toBe(429);
  });
});
