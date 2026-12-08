import { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../lib/prisma.js";
import { hashToken, newToken } from "../auth/session.js";
import { productImageOrder, productImageSelect, visibleVariantWhere } from "../catalog/public.js";
import { defaultThreshold } from "../inventory/service.js";
import { stockStatus, type StockInfo } from "../inventory/stock-status.js";
import { CART_LIFETIME_MS } from "./cookie.js";

// A cart is named by a random token in the visitor's cookie; only its hash is stored.

const MAX_LINES = 50;

const lineSelect = {
  variantId: true,
  quantity: true,
  variant: {
    select: {
      size: true,
      colourId: true,
      colour: { select: { name: true } },
      pricePaise: true,
      salePricePaise: true,
      stockOnHand: true,
      lowStockThreshold: true,
      product: {
        select: {
          title: true,
          slug: true,
          trackStock: true,
          images: { select: productImageSelect, orderBy: productImageOrder },
        },
      },
    },
  },
} satisfies Prisma.CartLineSelect;

type LineRow = Prisma.CartLineGetPayload<{ select: typeof lineSelect }>;

export type CartLine = {
  variantId: string;
  quantity: number;
  productTitle: string;
  slug: string;
  image: LineRow["variant"]["product"]["images"][number] | null;
  size: string | null;
  colourName: string | null;
  unitPricePaise: number | null;
  stock: StockInfo;
  available: boolean;
};

export type Cart = { lines: CartLine[] };

const emptyCart = (): Cart => ({ lines: [] });

/** While stock is low the public knows what is left, and a line may not ask for more. */
const capped = (quantity: number, { remaining }: StockInfo) =>
  remaining === null ? quantity : Math.min(quantity, remaining);

/** A hidden item keeps its name, so the visitor knows what to remove, but not its price or stock. */
function toCartLine({ variantId, quantity, variant }: LineRow, visible: boolean, threshold: number): CartLine {
  const { product, colour, colourId, size } = variant;
  const stock: StockInfo = visible
    ? stockStatus(product.trackStock, variant.stockOnHand, variant.lowStockThreshold ?? threshold)
    : { state: "sold_out", remaining: null };
  return {
    variantId,
    quantity: capped(quantity, stock),
    productTitle: product.title,
    slug: product.slug,
    // The picture of the chosen colour, if there is one.
    image: product.images.find((image) => colourId && image.colourId === colourId) ?? product.images[0] ?? null,
    size,
    colourName: colour?.name ?? null,
    unitPricePaise: visible ? (variant.salePricePaise ?? variant.pricePaise) : null,
    stock,
    available: stock.state !== "sold_out",
  };
}

async function linesOf(cartId: string): Promise<Cart> {
  const rows = await prisma.cartLine.findMany({
    where: { cartId },
    select: lineSelect,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const [visible, threshold] = await Promise.all([
    prisma.variant.findMany({
      where: { ...visibleVariantWhere, id: { in: rows.map((row) => row.variantId) } },
      select: { id: true },
    }),
    defaultThreshold(),
  ]);
  const shown = new Set(visible.map((variant) => variant.id));
  return { lines: rows.map((row) => toCartLine(row, shown.has(row.variantId), threshold)) };
}

/** Empty for a missing, unknown or expired token. Writes nothing. */
export async function getCart(token: string | undefined): Promise<Cart> {
  if (!token) return emptyCart();
  const cart = await prisma.cart.findUnique({
    where: { tokenHash: hashToken(token), expiresAt: { gt: new Date() } },
    select: { id: true },
  });
  return cart ? linesOf(cart.id) : emptyCart();
}

const variantNotFound = () => new AppError("NOT_FOUND", "Item not found");

/** What a new quantity may be. Something the public cannot see can only be removed. */
async function allowedQuantity(variantId: string, quantity: number): Promise<number> {
  if (quantity === 0) {
    if (!(await prisma.variant.count({ where: { id: variantId } }))) throw variantNotFound();
    return 0;
  }
  const variant = await prisma.variant.findUnique({
    where: { id: variantId, AND: visibleVariantWhere },
    select: { stockOnHand: true, lowStockThreshold: true, product: { select: { trackStock: true } } },
  });
  if (!variant) throw variantNotFound();
  const threshold = variant.lowStockThreshold ?? (await defaultThreshold());
  // A sold-out item keeps the quantity asked for; the line says it is unavailable.
  return capped(quantity, stockStatus(variant.product.trackStock, variant.stockOnHand, threshold));
}

/** The live cart of a token, locked until the transaction ends, so its writes take turns. */
async function lockCart(tx: Prisma.TransactionClient, token: string): Promise<string | undefined> {
  const [cart] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Cart" WHERE "tokenHash" = ${hashToken(token)} AND "expiresAt" > ${new Date()} FOR UPDATE`;
  return cart?.id;
}

/**
 * Sets one line; 0 removes it. A cart is created only to hold a line, always with a token of our own.
 * token in the result is the one the cookie should now carry, absent when there is no cart.
 */
export async function setCartLine(
  sent: string | undefined,
  variantId: string,
  requested: number,
): Promise<{ cart: Cart; token?: string }> {
  const quantity = await allowedQuantity(variantId, requested);

  const written = await prisma
    .$transaction(async (tx) => {
      let token = sent;
      let cartId = token ? await lockCart(tx, token) : undefined;
      const expiresAt = new Date(Date.now() + CART_LIFETIME_MS);

      if (cartId) {
        await tx.cart.update({ where: { id: cartId }, data: { expiresAt } });
      } else {
        if (quantity === 0) return null;
        token = newToken();
        ({ id: cartId } = await tx.cart.create({
          data: { tokenHash: hashToken(token), expiresAt },
          select: { id: true },
        }));
      }

      if (quantity === 0) {
        await tx.cartLine.deleteMany({ where: { cartId, variantId } });
      } else {
        const key = { cartId_variantId: { cartId, variantId } };
        const exists = await tx.cartLine.findUnique({ where: key, select: { id: true } });
        if (!exists && (await tx.cartLine.count({ where: { cartId } })) >= MAX_LINES) {
          throw new AppError("VALIDATION", `A cart holds at most ${MAX_LINES} different items`);
        }
        await tx.cartLine.upsert({ where: key, create: { cartId, variantId, quantity }, update: { quantity } });
      }
      return { cartId, token: token! };
    })
    .catch((error: unknown) => {
      // The variant was deleted after we looked it up.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") throw variantNotFound();
      throw error;
    });

  if (!written) return { cart: emptyCart() };
  return { cart: await linesOf(written.cartId), token: written.token };
}
