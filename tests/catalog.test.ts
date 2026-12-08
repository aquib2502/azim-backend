import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/lib/prisma.js";
import { recomputeMinPrice } from "../src/modules/catalog/service.js";
import { adminAgent, createCategory, makeProduct, productInput, resetDb, variantInput } from "./helpers.js";

const CATEGORIES = "/api/v1/admin/categories";
const COLOURS = "/api/v1/admin/colours";
const PRODUCTS = "/api/v1/admin/products";
const NUL = "a\u0000b";

type Admin = Awaited<ReturnType<typeof adminAgent>>;

let admin: Admin;
let categoryId: string;

beforeEach(async () => {
  await resetDb();
  admin = await adminAgent();
  categoryId = (await createCategory()).id;
});
afterAll(() => prisma.$disconnect());

const input = (overrides: Parameters<typeof productInput>[1] = {}) => productInput(categoryId, overrides);
const create = (overrides: Parameters<typeof productInput>[1] = {}) => admin.post(PRODUCTS).send(input(overrides));

async function created(overrides: Parameters<typeof productInput>[1] = {}) {
  const res = await create(overrides);
  expect(res.status, res.text).toBe(201);
  return res.body;
}

const createMedia = (name = "one") =>
  prisma.media.create({ data: { path: `/media/${name}.webp`, alt: name, width: 10, height: 20 } });

const createColour = (name = "Black", hex = "#000000") => prisma.colour.create({ data: { name, hex } });

const addMovement = (variantId: string) =>
  prisma.stockMovement.create({
    data: { variantId, reason: "opening", quantity: 3, balanceAfter: 3, userId: admin.userId, requestId: variantId },
  });

const minPrice = async (id: string) => (await prisma.product.findUniqueOrThrow({ where: { id } })).minPricePaise;

const auditRows = (entity: string) =>
  prisma.auditLog.findMany({
    where: { entity },
    select: { userId: true, action: true, entityId: true },
    orderBy: { createdAt: "asc" },
  });

describe("categories", () => {
  const body = { name: "Prayer Caps", shortName: "Caps" };

  it("creates one with defaults and lists them in order as a bare array", async () => {
    const res = await admin.post(CATEGORIES).send(body);
    expect(res.status, res.text).toBe(201);
    expect(res.body).toEqual({
      id: res.body.id,
      name: "Prayer Caps",
      shortName: "Caps",
      slug: "prayer-caps",
      description: "",
      image: null,
      imageDisplay: "cover",
      order: 1,
      active: true,
      sizeGuide: null,
    });

    const list = await admin.get(CATEGORIES);
    expect(list.body.map((category: { id: string }) => category.id)).toEqual([categoryId, res.body.id]);
    expect(await auditRows("Category")).toEqual([{ userId: admin.userId, action: "create", entityId: res.body.id }]);
  });

  it("numbers duplicate slugs and refuses a taken or malformed one", async () => {
    await admin.post(CATEGORIES).send(body);
    expect((await admin.post(CATEGORIES).send(body)).body.slug).toBe("prayer-caps-2");

    const taken = await admin.post(CATEGORIES).send({ ...body, slug: "prayer-caps" });
    expect(taken.status).toBe(409);
    expect(taken.body.error.code).toBe("CONFLICT");

    const bad = await admin.post(CATEGORIES).send({ ...body, slug: "Not A Slug" });
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.body.error.fields)).toEqual(["slug"]);
  });

  it("changes only the fields sent, keeping the slug on rename", async () => {
    const media = await createMedia();
    const sizeGuide = { columns: ["Size", "Chest"], rows: [["M", "40"]] };
    const { body: category } = await admin
      .post(CATEGORIES)
      .send({ ...body, description: "Caps", imageId: media.id, imageDisplay: "photo", active: false, sizeGuide });
    expect(category.image).toEqual({ id: media.id, path: "/media/one.webp", alt: "one", width: 10, height: 20 });

    const renamed = await admin.patch(`${CATEGORIES}/${category.id}`).send({ name: "Topi" });
    expect(renamed.status, renamed.text).toBe(200);
    expect(renamed.body).toEqual({ ...category, name: "Topi" });

    const cleared = await admin.patch(`${CATEGORIES}/${category.id}`).send({ imageId: null, sizeGuide: null });
    expect(cleared.body).toMatchObject({ image: null, sizeGuide: null, active: false, description: "Caps" });
    expect((await auditRows("Category")).map((row) => row.action)).toEqual(["create", "update", "update"]);
  });

  it("rejects an unknown image and a ragged size guide", async () => {
    const image = await admin.post(CATEGORIES).send({ ...body, imageId: "nope" });
    expect(image.status).toBe(400);
    expect(Object.keys(image.body.error.fields)).toEqual(["imageId"]);

    const guide = await admin.post(CATEGORIES).send({ ...body, sizeGuide: { columns: ["a", "b"], rows: [["1"]] } });
    expect(guide.status).toBe(400);
    expect(Object.keys(guide.body.error.fields)).toEqual(["sizeGuide.rows.0"]);
    expect(await prisma.category.count()).toBe(1);
  });

  it("reorders with every id exactly once", async () => {
    const second = await createCategory("Caps");
    const url = `${CATEGORIES}/order`;

    for (const ids of [[second.id], [second.id, second.id], [second.id, categoryId, "nope"]]) {
      const res = await admin.put(url).send({ ids });
      expect(res.status).toBe(400);
      expect(Object.keys(res.body.error.fields)).toEqual(["ids"]);
    }

    expect((await admin.put(url).send({ ids: [second.id, categoryId] })).status).toBe(204);
    const list = await admin.get(CATEGORIES);
    expect(list.body.map((category: { id: string }) => category.id)).toEqual([second.id, categoryId]);
    expect(await auditRows("Category")).toEqual([{ userId: admin.userId, action: "reorder", entityId: "all" }]);
  });

  it("answers IN_USE for a category with products, and deletes an empty one", async () => {
    await created();
    const used = await admin.delete(`${CATEGORIES}/${categoryId}`);
    expect(used.status).toBe(409);
    expect(used.body.error.code).toBe("IN_USE");
    expect(await prisma.category.count()).toBe(1);
    expect(await auditRows("Category")).toEqual([]);

    const empty = await createCategory("Empty");
    expect((await admin.delete(`${CATEGORIES}/${empty.id}`)).status).toBe(204);
    expect(await prisma.category.count()).toBe(1);
    expect(await auditRows("Category")).toEqual([{ userId: admin.userId, action: "delete", entityId: empty.id }]);
  });

  it("answers NOT_FOUND for an unknown id", async () => {
    expect((await admin.patch(`${CATEGORIES}/nope`).send({ name: "x" })).status).toBe(404);
    expect((await admin.delete(`${CATEGORIES}/nope`)).status).toBe(404);
  });
});

describe("colours", () => {
  it("creates, lists by name, updates and deletes", async () => {
    const white = await admin.post(COLOURS).send({ name: "White", hex: "#FFFFFF" });
    expect(white.status, white.text).toBe(201);
    expect(white.body).toEqual({ id: white.body.id, name: "White", hex: "#ffffff" });
    await createColour();
    expect((await admin.get(COLOURS)).body.map((colour: { name: string }) => colour.name)).toEqual(["Black", "White"]);

    const patched = await admin.patch(`${COLOURS}/${white.body.id}`).send({ hex: "#fefefe" });
    expect(patched.body).toEqual({ id: white.body.id, name: "White", hex: "#fefefe" });
    expect((await admin.delete(`${COLOURS}/${white.body.id}`)).status).toBe(204);
    expect((await auditRows("Colour")).map((row) => row.action)).toEqual(["create", "update", "delete"]);
  });

  it("rejects a bad hex and a duplicate name", async () => {
    await createColour();
    for (const hex of ["000000", "#000", "#gggggg"]) {
      expect((await admin.post(COLOURS).send({ name: "Red", hex })).status).toBe(400);
    }
    const duplicate = await admin.post(COLOURS).send({ name: "Black", hex: "#111111" });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe("CONFLICT");
  });

  it("answers IN_USE for a colour used by a variant", async () => {
    const colour = await createColour();
    await created({ variants: [variantInput({ colourId: colour.id })] });
    const res = await admin.delete(`${COLOURS}/${colour.id}`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("IN_USE");
    expect(await prisma.colour.count()).toBe(1);
  });

  it("answers NOT_FOUND for an unknown id", async () => {
    expect((await admin.patch(`${COLOURS}/nope`).send({ name: "x" })).status).toBe(404);
    expect((await admin.delete(`${COLOURS}/nope`)).status).toBe(404);
  });
});

describe("product validation", () => {
  const rejects = async (overrides: Parameters<typeof productInput>[1], field: string) => {
    const res = await create(overrides);
    expect(res.status, res.text).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION");
    expect(Object.keys(res.body.error.fields)).toEqual([field]);
    expect(await prisma.product.count()).toBe(0);
  };

  it("needs at least one variant", () => rejects({ variants: [] }, "variants"));

  it.each([10000, 10001])("refuses a sale price of %i on a price of 10000", (salePricePaise) =>
    rejects({ variants: [variantInput({ salePricePaise })] }, "variants.0.salePricePaise"),
  );

  it("refuses a sale price without a price", () =>
    rejects({ variants: [variantInput({ pricePaise: null, salePricePaise: 1 })] }, "variants.0.salePricePaise"));

  it.each([-1, 10.5, 2_147_483_648])("refuses a price of %d", (pricePaise) =>
    rejects({ variants: [variantInput({ pricePaise })] }, "variants.0.pricePaise"),
  );

  it("refuses unknown references", async () => {
    await rejects({ categoryId: "nope" }, "categoryId");
    await rejects({ variants: [variantInput({ colourId: "nope" })] }, "variants.0.colourId");
    await rejects({ variants: [variantInput({ id: "nope" })] }, "variants.0.id");
    await rejects({ images: [{ mediaId: "nope", colourId: null, display: "cover", order: 0 }] }, "images.0.mediaId");
    const media = await createMedia();
    await rejects(
      { images: [{ mediaId: media.id, colourId: "nope", display: "cover", order: 0 }] },
      "images.0.colourId",
    );
  });

  it("needs every field, so an update never blanks one by omission", async () => {
    // JSON drops an undefined value, so the field is simply absent.
    const res = await admin.post(PRODUCTS).send({ ...input(), description: undefined });
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.error.fields)).toEqual(["description"]);
  });

  it("answers CONFLICT for two variants with the same size and colour", async () => {
    const colour = await createColour();
    for (const same of [
      { size: null, colourId: null },
      { size: "M", colourId: colour.id },
    ]) {
      const res = await create({ variants: [variantInput(same), variantInput(same)] });
      expect(res.status, res.text).toBe(409);
      expect(res.body.error.code).toBe("CONFLICT");
    }
    expect(await prisma.product.count()).toBe(0);
    expect(await auditRows("Product")).toEqual([]);
  });

  it("treats a blank size as no size", async () => {
    const product = await created({ variants: [variantInput({ size: "  " })] });
    expect(product.variants[0].size).toBeNull();
  });
});

describe("products", () => {
  it("returns the contract's Product shape and records the write", async () => {
    const colour = await createColour();
    const media = await createMedia();
    const product = await created({
      description: "A guide",
      tags: ["salah", "salah"],
      needs: ["books"],
      audiences: ["child"],
      purposes: ["learning"],
      images: [{ mediaId: media.id, colourId: colour.id, display: "photo", order: 1 }],
      variants: [variantInput({ size: "S", colourId: colour.id }), variantInput({ size: "M", sku: "MY-SKU" })],
    });

    expect(product).toEqual({
      id: product.id,
      title: "Namaz Guide",
      slug: "namaz-guide",
      description: "A guide",
      categoryId,
      active: true,
      featured: false,
      trackStock: false,
      tags: ["salah"],
      needs: ["books"],
      audiences: ["child"],
      purposes: ["learning"],
      images: [
        {
          id: product.images[0].id,
          media: { id: media.id, path: "/media/one.webp", alt: "one", width: 10, height: 20 },
          colourId: colour.id,
          display: "photo",
          order: 1,
        },
      ],
      variants: [
        {
          id: product.variants[0].id,
          size: "S",
          colour: { id: colour.id, name: "Black", hex: "#000000" },
          sku: expect.stringMatching(/^AZ-[A-Z2-7]{6}$/),
          pricePaise: 10000,
          salePricePaise: null,
          lowStockThreshold: null,
          stockOnHand: 0,
          active: true,
        },
        expect.objectContaining({ size: "M", colour: null, sku: "MY-SKU" }),
      ],
    });
    expect((await admin.get(`${PRODUCTS}/${product.id}`)).body).toEqual(product);
    expect(await auditRows("Product")).toEqual([{ userId: admin.userId, action: "create", entityId: product.id }]);
  });

  it("numbers the slugs of repeated titles", async () => {
    expect((await created()).slug).toBe("namaz-guide");
    expect((await created()).slug).toBe("namaz-guide-2");
    expect((await created()).slug).toBe("namaz-guide-3");
  });

  it("gives a title with nothing to slug a fallback", async () => {
    expect((await created({ title: "نماز" })).slug).toBe("product");
  });

  it("keeps the slug on rename, and changes it only when asked", async () => {
    const product = await created();
    const url = `${PRODUCTS}/${product.id}`;
    const renamed = await admin.patch(url).send(input({ title: "Other", variants: [] }));
    expect(renamed.status).toBe(400);

    const kept = await admin.patch(url).send(input({ title: "Other", variants: [variantInput()] }));
    expect(kept.status, kept.text).toBe(200);
    expect(kept.body).toMatchObject({ title: "Other", slug: "namaz-guide" });

    expect((await admin.patch(url).send(input({ slug: "salah" }))).body.slug).toBe("salah");
    await created();
    const taken = await admin.patch(url).send(input({ slug: "namaz-guide" }));
    expect(taken.status).toBe(409);
    expect(taken.body.error.code).toBe("CONFLICT");
  });

  it("keeps minPricePaise at the cheapest active effective price", async () => {
    const product = await created({
      variants: [
        variantInput({ size: "S", pricePaise: 9000 }),
        variantInput({ size: "M", pricePaise: 12000, salePricePaise: 8000 }),
        variantInput({ size: "L", pricePaise: 100, active: false }),
        variantInput({ size: "XL", pricePaise: null }),
      ],
    });
    expect(await minPrice(product.id)).toBe(8000);

    const url = `${PRODUCTS}/${product.id}`;
    await admin.patch(url).send(input({ variants: [variantInput({ id: product.variants[0].id, size: "S" })] }));
    expect(await minPrice(product.id)).toBe(10000);

    await admin.patch(url).send(input({ variants: [variantInput({ pricePaise: null })] }));
    expect(await minPrice(product.id)).toBeNull();
  });

  it("recomputes the minimum price inside a caller's transaction", async () => {
    const product = await makeProduct();
    await prisma.$transaction(async (tx) => {
      await tx.variant.updateMany({ where: { productId: product.id }, data: { active: false } });
      await recomputeMinPrice(tx, product.id);
    });
    expect(await minPrice(product.id)).toBeNull();
  });

  it("can be created by the system, with no user", async () => {
    const product = await makeProduct();
    expect(product.variants).toHaveLength(1);
    expect(await auditRows("Product")).toEqual([{ userId: null, action: "create", entityId: product.id }]);
  });

  it("updates variants in place, adds new ones and removes the missing", async () => {
    const product = await created({ variants: [variantInput({ size: "S" }), variantInput({ size: "M" })] });
    const [small, medium] = product.variants;
    const res = await admin.patch(`${PRODUCTS}/${product.id}`).send(
      input({
        variants: [variantInput({ id: small.id, size: "S", pricePaise: 500 }), variantInput({ size: "L" })],
      }),
    );

    expect(res.status, res.text).toBe(200);
    expect(res.body.variants).toEqual([
      { ...small, pricePaise: 500 },
      expect.objectContaining({ size: "L" }),
    ]);
    expect(await prisma.variant.findUnique({ where: { id: medium.id } })).toBeNull();
    expect((await auditRows("Product")).map((row) => row.action)).toEqual(["create", "update"]);
  });

  it("lets variants swap sizes and SKUs, and reuse a removed variant's", async () => {
    const product = await created({
      variants: [variantInput({ size: "S", sku: "A" }), variantInput({ size: "M", sku: "B" })],
    });
    const [first, second] = product.variants;
    const url = `${PRODUCTS}/${product.id}`;
    const swapped = await admin.patch(url).send(
      input({
        variants: [
          variantInput({ id: first.id, size: "M", sku: "B" }),
          variantInput({ id: second.id, size: "S", sku: "A" }),
        ],
      }),
    );
    expect(swapped.status, swapped.text).toBe(200);
    expect(swapped.body.variants.map((variant: { size: string; sku: string }) => [variant.size, variant.sku])).toEqual([
      ["M", "B"],
      ["S", "A"],
    ]);

    const replaced = await admin.patch(url).send(input({ variants: [variantInput({ size: "M", sku: "B" })] }));
    expect(replaced.status, replaced.text).toBe(200);
  });

  it("refuses a variant id of another product, or the same id twice", async () => {
    const mine = await created();
    const other = await created();
    const url = `${PRODUCTS}/${mine.id}`;
    const foreign = await admin.patch(url).send(input({ variants: [variantInput({ id: other.variants[0].id })] }));
    expect(foreign.status).toBe(400);
    expect(Object.keys(foreign.body.error.fields)).toEqual(["variants.0.id"]);

    const id = mine.variants[0].id;
    const twice = await admin
      .patch(url)
      .send(input({ variants: [variantInput({ id }), variantInput({ id, size: "M" })] }));
    expect(twice.status).toBe(400);
    expect(Object.keys(twice.body.error.fields)).toEqual(["variants.1.id"]);
  });

  it("replaces the images with those sent", async () => {
    const one = await createMedia("one");
    const two = await createMedia("two");
    const image = (mediaId: string, order: number) => ({ mediaId, colourId: null, display: "cover" as const, order });
    const product = await created({ images: [image(one.id, 0)] });

    const res = await admin.patch(`${PRODUCTS}/${product.id}`).send(
      input({ images: [image(one.id, 1), image(two.id, 0)] }),
    );
    expect(res.body.images.map((row: { media: { id: string } }) => row.media.id)).toEqual([two.id, one.id]);
    expect(await prisma.productImage.count()).toBe(2);
  });

  it("never changes stock", async () => {
    const product = await created();
    const id = product.variants[0].id;
    await prisma.variant.update({ where: { id }, data: { stockOnHand: 7 } });

    const body = { ...input(), trackStock: true, variants: [{ ...variantInput({ id }), stockOnHand: 99 }] };
    const res = await admin.patch(`${PRODUCTS}/${product.id}`).send(body);
    expect(res.status, res.text).toBe(200);
    expect(res.body.trackStock).toBe(false);
    expect(res.body.variants[0].stockOnHand).toBe(7);

    const fresh = await admin.post(PRODUCTS).send({ ...input(), variants: [{ ...variantInput(), stockOnHand: 99 }] });
    expect(fresh.body.variants[0].stockOnHand).toBe(0);
  });

  it("refuses to remove a variant that has stock history, changing nothing", async () => {
    const product = await created({ variants: [variantInput({ size: "S" }), variantInput({ size: "M" })] });
    const [small, medium] = product.variants;
    await addMovement(medium.id);

    const res = await admin
      .patch(`${PRODUCTS}/${product.id}`)
      .send(input({ title: "Changed", variants: [variantInput({ id: small.id, size: "S" })] }));
    expect(res.status, res.text).toBe(409);
    expect(res.body.error.code).toBe("IN_USE");
    expect((await admin.get(`${PRODUCTS}/${product.id}`)).body).toEqual(product);
    expect(await prisma.stockMovement.count()).toBe(1);
    expect((await auditRows("Product")).map((row) => row.action)).toEqual(["create"]);
  });

  describe("a variant with stock history", () => {
    async function withHistory() {
      const black = await createColour();
      const product = await created({ variants: [variantInput({ size: "M", colourId: black.id, sku: "CAP-M" })] });
      const id: string = product.variants[0].id;
      await addMovement(id);
      const save = (overrides: Parameters<typeof variantInput>[0], title = "Namaz Guide") =>
        admin
          .patch(`${PRODUCTS}/${product.id}`)
          .send(input({ title, variants: [variantInput({ id, size: "M", colourId: black.id, ...overrides })] }));
      return { product, save };
    }

    it.each([
      ["size", async () => ({ size: "L" })],
      ["size to none", async () => ({ size: null })],
      ["colour", async () => ({ colourId: (await createColour("White", "#ffffff")).id })],
      ["colour to none", async () => ({ colourId: null })],
    ])("cannot change its %s, and nothing is saved", async (_what, change) => {
      const { product, save } = await withHistory();
      const row = await prisma.variant.findFirstOrThrow();

      const res = await save({ ...(await change()), pricePaise: 1 }, "Changed");
      expect(res.status, res.text).toBe(409);
      expect(res.body.error.code).toBe("IN_USE");
      expect(res.body.error.message).toMatch(/deactivate it and add a new variant/i);
      expect(await prisma.variant.findFirstOrThrow()).toEqual(row);
      expect((await admin.get(`${PRODUCTS}/${product.id}`)).body).toEqual(product);
      expect((await auditRows("Product")).map((entry) => entry.action)).toEqual(["create"]);
    });

    it("saves with the same size and colour resubmitted", async () => {
      const { save } = await withHistory();
      const res = await save({ size: " M " }, "Changed");
      expect(res.status, res.text).toBe(200);
      expect(res.body.title).toBe("Changed");
      expect(res.body.variants[0]).toMatchObject({ size: "M", sku: "CAP-M" });
    });

    it("can still change its price, SKU and active flag", async () => {
      const { save } = await withHistory();
      const res = await save({ pricePaise: 500, salePricePaise: 400, sku: "CAP-NEW", active: false });
      expect(res.status, res.text).toBe(200);
      expect(res.body.variants[0]).toMatchObject({
        size: "M",
        pricePaise: 500,
        salePricePaise: 400,
        sku: "CAP-NEW",
        active: false,
      });
    });
  });

  it("refuses to delete a product that has stock history", async () => {
    const product = await created();
    await addMovement(product.variants[0].id);

    const res = await admin.delete(`${PRODUCTS}/${product.id}`);
    expect(res.status, res.text).toBe(409);
    expect(res.body.error.code).toBe("IN_USE");
    expect(await prisma.product.count()).toBe(1);
    expect(await prisma.variant.count()).toBe(1);
    expect(await prisma.stockMovement.count()).toBe(1);
  });

  it("deletes a product without history, with its variants, images and cart lines", async () => {
    const media = await createMedia();
    const product = await created({ images: [{ mediaId: media.id, colourId: null, display: "cover", order: 0 }] });
    await prisma.cart.create({
      data: {
        tokenHash: "t",
        expiresAt: new Date(Date.now() + 1000),
        lines: { create: { variantId: product.variants[0].id, quantity: 1 } },
      },
    });

    expect((await admin.delete(`${PRODUCTS}/${product.id}`)).status).toBe(204);
    expect(await prisma.product.count()).toBe(0);
    expect(await prisma.variant.count()).toBe(0);
    expect(await prisma.productImage.count()).toBe(0);
    expect(await prisma.cartLine.count()).toBe(0);
    expect(await prisma.media.count()).toBe(1);
    expect((await auditRows("Product")).map((row) => row.action)).toEqual(["create", "delete"]);
  });

  it("answers NOT_FOUND for an unknown id", async () => {
    expect((await admin.get(`${PRODUCTS}/nope`)).status).toBe(404);
    expect((await admin.patch(`${PRODUCTS}/nope`).send(input())).status).toBe(404);
    expect((await admin.delete(`${PRODUCTS}/nope`)).status).toBe(404);
  });
});

describe("product list", () => {
  const titles = (res: { body: { items: { title: string }[] } }) => res.body.items.map((item) => item.title);

  it("pages, newest first", async () => {
    for (const title of ["One", "Two", "Three"]) await created({ title });

    const first = await admin.get(PRODUCTS);
    expect(first.body).toMatchObject({ page: 1, pageSize: 20, total: 3 });
    expect(titles(first)).toEqual(["Three", "Two", "One"]);

    const second = await admin.get(`${PRODUCTS}?page=2&pageSize=2`);
    expect(second.body).toMatchObject({ page: 2, pageSize: 2, total: 3 });
    expect(titles(second)).toEqual(["One"]);
  });

  it("filters by text in the title or SKU, category and active", async () => {
    const other = await createCategory("Caps");
    await created({ title: "Namaz Guide", variants: [variantInput({ sku: "BOOK-1" })] });
    await created({ title: "100% Cotton Cap", categoryId: other.id, active: false });

    expect(titles(await admin.get(`${PRODUCTS}?q=namaz`))).toEqual(["Namaz Guide"]);
    expect(titles(await admin.get(`${PRODUCTS}?q=book-1`))).toEqual(["Namaz Guide"]);
    expect(titles(await admin.get(`${PRODUCTS}?q=${encodeURIComponent("%")}`))).toEqual(["100% Cotton Cap"]);
    expect(titles(await admin.get(`${PRODUCTS}?q=_`))).toEqual([]);
    expect(titles(await admin.get(`${PRODUCTS}?categoryId=${other.id}`))).toEqual(["100% Cotton Cap"]);
    expect(titles(await admin.get(`${PRODUCTS}?active=true`))).toEqual(["Namaz Guide"]);
    expect(titles(await admin.get(`${PRODUCTS}?active=false`))).toEqual(["100% Cotton Cap"]);
  });

  it.each(["page=0", "page=x", "pageSize=101", "pageSize=0", "active=yes"])("rejects %s", async (query) => {
    const res = await admin.get(`${PRODUCTS}?${query}`);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION");
  });
});

describe("NUL characters", () => {
  const encoded = "a%00b";

  it.each([
    ["post", CATEGORIES, { name: NUL, shortName: "x" }],
    ["post", CATEGORIES, { name: "x", shortName: "x", description: NUL }],
    ["post", CATEGORIES, { name: "x", shortName: "x", imageId: NUL }],
    ["post", CATEGORIES, { name: "x", shortName: "x", sizeGuide: { columns: [NUL], rows: [] } }],
    ["patch", `${CATEGORIES}/${encoded}`, { name: "x" }],
    ["put", `${CATEGORIES}/order`, { ids: [NUL] }],
    ["delete", `${CATEGORIES}/${encoded}`, undefined],
    ["post", COLOURS, { name: NUL, hex: "#000000" }],
    ["delete", `${COLOURS}/${encoded}`, undefined],
    ["get", `${PRODUCTS}?q=${encoded}`, undefined],
    ["get", `${PRODUCTS}?categoryId=${encoded}`, undefined],
    ["get", `${PRODUCTS}/${encoded}`, undefined],
    ["delete", `${PRODUCTS}/${encoded}`, undefined],
    ["delete", `/api/v1/admin/users/${encoded}`, undefined],
    ["post", "/api/v1/admin/users", { email: "a\u0000@example.com", password: "long enough password" }],
    ["post", "/api/v1/admin/auth/login", { email: NUL, password: "x" }],
  ] as const)("answers VALIDATION to %s %s %j", async (method, url, body) => {
    const res = await admin[method](url).send(body);
    expect(res.status, res.text).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION");
  });

  it.each([
    { title: NUL },
    { description: NUL },
    { categoryId: NUL },
    { tags: [NUL] },
    { variants: [variantInput({ size: NUL })] },
    { variants: [variantInput({ sku: NUL })] },
    { variants: [variantInput({ colourId: NUL })] },
    { variants: [variantInput({ id: NUL })] },
    { images: [{ mediaId: NUL, colourId: null, display: "cover" as const, order: 0 }] },
  ])("answers VALIDATION to a product with %j", async (overrides) => {
    const res = await create(overrides);
    expect(res.status, res.text).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION");
  });
});

describe("guard", () => {
  it.each([CATEGORIES, COLOURS, PRODUCTS])("needs the CSRF token to write to %s", async (url) => {
    const res = await admin.post(url).set("x-csrf-token", "wrong").send({});
    expect(res.status).toBe(403);
  });
});
