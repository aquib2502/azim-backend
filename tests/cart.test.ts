import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { prisma } from "../src/lib/prisma.js";
import { purgeExpired, startPurgeSchedule } from "../src/lib/purge.js";
import { createColour } from "../src/modules/catalog/service.js";
import { hashToken } from "../src/modules/auth/session.js";
import { createAdmin, makeProduct, resetDb, variantInput } from "./helpers.js";

const CART = "/api/v1/store/cart";
const ORIGIN = env.ALLOWED_ORIGINS[0]!;
const DAY_MS = 24 * 60 * 60 * 1000;
const app = createApp();

beforeEach(resetDb);
afterEach(() => vi.useRealTimers());
afterAll(() => prisma.$disconnect());

const put = (variantId: string, quantity: unknown, cookie?: string) => {
  const req = request(app).put(`${CART}/lines/${variantId}`).set("origin", ORIGIN);
  if (cookie) req.set("cookie", cookie);
  return req.send({ quantity });
};
const getCart = async (cookie?: string) => {
  const req = request(app).get(CART);
  if (cookie) req.set("cookie", cookie);
  const res = await req;
  expect(res.status, res.text).toBe(200);
  return res.body;
};
const cookieOf = (res: request.Response) => res.headers["set-cookie"]![0]!.split(";")[0]!;

/** A cart holding one line, with the cookie that names it. */
async function startCart(variantId: string, quantity = 1) {
  const res = await put(variantId, quantity);
  expect(res.status, res.text).toBe(200);
  return { cookie: cookieOf(res), body: res.body };
}

async function simpleVariant(title = "Miswak", stockOnHand?: number, lowStockThreshold: number | null = null) {
  const product = await makeProduct({ title, variants: [variantInput({ lowStockThreshold })] });
  const variantId = product.variants[0]!.id;
  if (stockOnHand !== undefined) await setStock(product.id, variantId, stockOnHand);
  return { product, variantId };
}

async function setStock(productId: string, variantId: string, stockOnHand: number) {
  await prisma.product.update({ where: { id: productId }, data: { trackStock: true } });
  await prisma.variant.update({ where: { id: variantId }, data: { stockOnHand } });
}

const quantities = () => prisma.cartLine.findMany({ select: { quantity: true } });

describe("reading a cart", () => {
  it("is empty without a cookie, and nothing is created", async () => {
    const res = await request(app).get(CART);

    expect(res.body).toEqual({ lines: [] });
    expect(res.headers["set-cookie"]).toBeUndefined();
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(await prisma.cart.count()).toBe(0);
  });

  it("is empty for a cookie that names no cart or an expired one", async () => {
    const { variantId } = await simpleVariant();
    const { cookie } = await startCart(variantId);

    expect(await getCart("azim_cart=guess")).toEqual({ lines: [] });
    await prisma.cart.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await getCart(cookie)).toEqual({ lines: [] });
  });
});

describe("writing a line", () => {
  it("creates the cart and its cookie, and keeps only a hash of the token", async () => {
    const colour = await createColour({ name: "Black", hex: "#000000" }, null);
    const [plain, black] = await Promise.all(
      ["plain", "black"].map((name) =>
        prisma.media.create({ data: { path: `/media/${name}.webp`, alt: name, width: 4, height: 2 } }),
      ),
    );
    const product = await makeProduct({
      title: "Thobe",
      images: [
        { mediaId: plain!.id, colourId: null, display: "cover", order: 0 },
        { mediaId: black!.id, colourId: colour.id, display: "photo", order: 1 },
      ],
      variants: [variantInput({ size: "M", colourId: colour.id, pricePaise: 5000, salePricePaise: 4000 })],
    });
    const variantId = product.variants[0]!.id;

    const res = await put(variantId, 2);

    expect(res.status, res.text).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const expected = {
      lines: [
        {
          variantId,
          quantity: 2,
          productTitle: "Thobe",
          slug: product.slug,
          image: {
            id: product.images[1]!.id,
            media: { id: black!.id, path: "/media/black.webp", alt: "black", width: 4, height: 2 },
            colourId: colour.id,
            display: "photo",
            order: 1,
          },
          size: "M",
          colourName: "Black",
          unitPricePaise: 4000,
          stock: { state: "untracked", remaining: null },
          available: true,
        },
      ],
    };
    expect(res.body).toEqual(expected);

    const [header] = res.headers["set-cookie"] as unknown as string[];
    expect(header).toMatch(/^azim_cart=[A-Za-z0-9_-]{43};/);
    expect(header).toContain("Max-Age=2592000");
    expect(header).toContain("Path=/");
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Lax");
    expect(header).not.toContain("Secure");
    const token = cookieOf(res).split("=")[1]!;
    const cart = await prisma.cart.findFirstOrThrow();
    expect(cart.tokenHash).toBe(hashToken(token));
    expect(cart.expiresAt.getTime()).toBeGreaterThan(Date.now() + 29 * DAY_MS);
    expect(await getCart(cookieOf(res))).toEqual(expected);
  });

  it("marks the cookie Secure in production", async () => {
    const { variantId } = await simpleVariant();
    const before = env.NODE_ENV;
    env.NODE_ENV = "production";
    try {
      expect((await put(variantId, 1)).headers["set-cookie"]![0]).toContain("Secure");
    } finally {
      env.NODE_ENV = before;
    }
  });

  it("changes the quantity, adds a second line and removes with 0, extending the expiry", async () => {
    const first = await simpleVariant("First");
    const second = await simpleVariant("Second");
    const { cookie } = await startCart(first.variantId);
    await prisma.cart.updateMany({ data: { expiresAt: new Date(Date.now() + DAY_MS) } });

    await put(second.variantId, 3, cookie);
    const changed = await put(first.variantId, 5, cookie);

    expect(changed.body.lines.map((line: { quantity: number }) => line.quantity)).toEqual([5, 3]);
    expect(cookieOf(changed)).toBe(cookie);
    expect(await prisma.cart.count()).toBe(1);
    expect((await prisma.cart.findFirstOrThrow()).expiresAt.getTime()).toBeGreaterThan(Date.now() + 29 * DAY_MS);

    const removed = await put(first.variantId, 0, cookie);
    expect(removed.body.lines.map((line: { productTitle: string }) => line.productTitle)).toEqual(["Second"]);
  });

  it("creates nothing for a removal without a cart", async () => {
    const { variantId } = await simpleVariant();

    const res = await put(variantId, 0);

    expect(res.body).toEqual({ lines: [] });
    expect(res.headers["set-cookie"]).toBeUndefined();
    expect(await prisma.cart.count()).toBe(0);
  });

  it("never adopts a token the client made up", async () => {
    const { variantId } = await simpleVariant();

    const res = await put(variantId, 1, "azim_cart=chosen-by-the-client");

    expect(cookieOf(res)).not.toBe("azim_cart=chosen-by-the-client");
    expect((await prisma.cart.findFirstOrThrow()).tokenHash).not.toBe(hashToken("chosen-by-the-client"));
  });

  it.each([100, -1, 1.5, "2", null, undefined])("refuses the quantity %s", async (quantity) => {
    const { variantId } = await simpleVariant();

    const res = await put(variantId, quantity);

    expect(res.status, res.text).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION");
    expect(await prisma.cart.count()).toBe(0);
  });

  it("refuses an unknown variant", async () => {
    for (const quantity of [1, 0]) {
      const res = await put("nothing", quantity);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe("NOT_FOUND");
    }
    expect((await put("a%00b", 1)).status).toBe(400);
    expect(await prisma.cart.count()).toBe(0);
  });

  it.each([
    ["no Origin", undefined],
    ["a foreign Origin", "https://evil.example"],
    ["an Origin that only starts like ours", `${ORIGIN}.evil.example`],
    ["the null Origin", "null"],
  ])("refuses %s", async (_name, origin) => {
    const { variantId } = await simpleVariant();
    const req = request(app).put(`${CART}/lines/${variantId}`);
    if (origin) req.set("origin", origin);

    const res = await req.send({ quantity: 1 });

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("CSRF");
    expect(await prisma.cart.count()).toBe(0);
  });

  it("holds at most 50 distinct lines, even when writes arrive together", async () => {
    const product = await makeProduct({
      variants: Array.from({ length: 52 }, (_, i) => variantInput({ size: `s${i}` })),
    });
    const ids = product.variants.map((variant) => variant.id);
    const { cookie } = await startCart(ids[0]!);
    const { id: cartId } = await prisma.cart.findFirstOrThrow();
    await prisma.cartLine.createMany({
      data: ids.slice(1, 49).map((variantId) => ({ cartId, variantId, quantity: 1 })),
    });

    const racing = await Promise.all([put(ids[49]!, 1, cookie), put(ids[50]!, 1, cookie), put(ids[51]!, 1, cookie)]);

    expect(racing.map((res) => res.status).sort()).toEqual([200, 400, 400]);
    expect(await prisma.cartLine.count()).toBe(50);
    expect((await put(ids[0]!, 7, cookie)).status).toBe(200);
    const refused = racing.find((res) => res.status === 400)!;
    expect(refused.body.error).toMatchObject({
      code: "VALIDATION",
      message: "A cart holds at most 50 different items",
    });
  });

  it("takes the same new line twice at once", async () => {
    const first = await simpleVariant("First");
    const second = await simpleVariant("Second");
    const { cookie } = await startCart(first.variantId);

    const both = await Promise.all([put(second.variantId, 2, cookie), put(second.variantId, 2, cookie)]);

    expect(both.map((res) => res.status)).toEqual([200, 200]);
    expect(await prisma.cartLine.count()).toBe(2);
  });
});

describe("stock and visibility in the cart", () => {
  it("caps the quantity to what is left when stock is low", async () => {
    const { variantId } = await simpleVariant("Cap", 2);

    const { body } = await startCart(variantId, 9);

    expect(body.lines[0]).toMatchObject({ quantity: 2, stock: { state: "low", remaining: 2 }, available: true });
    expect(await quantities()).toEqual([{ quantity: 2 }]);
  });

  it("caps on reading when stock has fallen since, without writing", async () => {
    const { product, variantId } = await simpleVariant("Cap", 20);
    const { cookie } = await startCart(variantId, 9);
    await setStock(product.id, variantId, 3);

    expect((await getCart(cookie)).lines[0]).toMatchObject({ quantity: 3, available: true });
    expect(await quantities()).toEqual([{ quantity: 9 }]);
  });

  it("does not cap above the threshold, which would give the quantity away", async () => {
    const { variantId } = await simpleVariant("Cap", 20);

    const { body } = await startCart(variantId, 99);

    expect(body.lines[0]).toMatchObject({ quantity: 99, stock: { state: "in_stock", remaining: null } });
  });

  it("uses the variant's own threshold", async () => {
    const { variantId } = await simpleVariant("Cap", 8, 10);

    expect((await startCart(variantId, 9)).body.lines[0]).toMatchObject({
      quantity: 8,
      stock: { state: "low", remaining: 8 },
    });
  });

  it("keeps a sold-out line and its quantity, unavailable", async () => {
    const { product, variantId } = await simpleVariant("Cap", 20);
    const { cookie } = await startCart(variantId, 4);
    await setStock(product.id, variantId, 0);

    const sold = { quantity: 4, stock: { state: "sold_out", remaining: null }, available: false };
    expect((await getCart(cookie)).lines).toEqual([expect.objectContaining(sold)]);
    expect((await put(variantId, 6, cookie)).body.lines[0]).toMatchObject({ ...sold, quantity: 6 });
  });

  it.each(["product", "variant", "category"] as const)(
    "keeps a line whose %s was deactivated, unavailable and without price or stock",
    async (what) => {
      const product = await makeProduct({ variants: [variantInput({ size: "S" }), variantInput({ size: "M" })] });
      const variantId = product.variants[0]!.id;
      await setStock(product.id, variantId, 2);
      const { cookie } = await startCart(variantId, 2);
      const off = { data: { active: false } };
      if (what === "product") await prisma.product.update({ where: { id: product.id }, ...off });
      if (what === "variant") await prisma.variant.update({ where: { id: variantId }, ...off });
      if (what === "category") await prisma.category.update({ where: { id: product.categoryId }, ...off });

      expect((await getCart(cookie)).lines).toEqual([
        expect.objectContaining({
          variantId,
          quantity: 2,
          unitPricePaise: null,
          stock: { state: "sold_out", remaining: null },
          available: false,
        }),
      ]);
      expect((await put(variantId, 1, cookie)).status).toBe(404);
      expect((await put(variantId, 1)).status).toBe(404);
      expect((await put(variantId, 0, cookie)).body).toEqual({ lines: [] });
    },
  );
});

describe("purge", () => {
  const past = () => new Date(Date.now() - 1000);
  const future = () => new Date(Date.now() + DAY_MS);

  async function seedExpired() {
    const user = await createAdmin();
    const { variantId } = await simpleVariant();
    const line = { create: { variantId, quantity: 1 } };
    await prisma.cart.create({ data: { tokenHash: "old", expiresAt: past(), lines: line } });
    await prisma.cart.create({ data: { tokenHash: "new", expiresAt: future(), lines: line } });
    for (const [tokenHash, expiresAt] of [
      ["old", past()],
      ["new", future()],
    ] as const) {
      await prisma.session.create({ data: { tokenHash, csrfToken: "x", userId: user.id, expiresAt } });
    }
  }

  const left = async () => ({
    carts: (await prisma.cart.findMany()).map((row) => row.tokenHash),
    sessions: (await prisma.session.findMany()).map((row) => row.tokenHash),
    lines: await prisma.cartLine.count(),
  });

  it("deletes only the expired carts and sessions", async () => {
    await seedExpired();

    expect(await purgeExpired()).toEqual({ carts: 1, sessions: 1 });

    expect(await left()).toEqual({ carts: ["new"], sessions: ["new"], lines: 1 });
  });

  it("runs at once and then daily, without keeping the process alive", async () => {
    const interval = vi.spyOn(globalThis, "setInterval");
    const run = vi.fn(async () => {});
    const stop = startPurgeSchedule(run);
    const timer = interval.mock.results[0]!.value as NodeJS.Timeout;
    expect(interval.mock.calls[0]![1]).toBe(DAY_MS);
    expect(timer.hasRef()).toBe(false);
    expect(run).toHaveBeenCalledTimes(1);
    stop();
    interval.mockRestore();

    vi.useFakeTimers();
    const again = startPurgeSchedule(run);
    await vi.advanceTimersByTimeAsync(2 * DAY_MS);
    expect(run).toHaveBeenCalledTimes(4);
    again();
    await vi.advanceTimersByTimeAsync(DAY_MS);
    expect(run).toHaveBeenCalledTimes(4);
  });

  it("survives a failed run", async () => {
    vi.useFakeTimers();
    const run = vi.fn(async () => {
      throw new Error("database away");
    });
    const stop = startPurgeSchedule(run);

    await vi.advanceTimersByTimeAsync(DAY_MS);

    expect(run).toHaveBeenCalledTimes(2);
    stop();
  });
});
