# Azim commerce: plan overview and API contract

**Spec:** `docs/superpowers/specs/2026-12-08-azim-commerce-design.md`

## Plans, in build order

| # | File | Delivers | Tasks |
|---|---|---|---|
| 1 | `2026-12-08-azim-1-backend.md` | API, database, Docker, seed data | B1–B9 |
| 2 | `2026-12-08-azim-2-admin.md` | Admin panel and CMS | A1–A6 |
| 3 | `2026-12-08-azim-3-storefront.md` | Full store, deployment files, end-to-end check | S1–S7 |

Every plan implements against the contract below. A change to the contract is made here first.

## Global Constraints

- TypeScript `strict` everywhere. Node 22. npm.
- No `localStorage` or `sessionStorage`. No Cloudinary or external image service.
- Money is an integer number of paise. Display as `₹` with `en-IN` grouping.
- Days are bucketed in `Asia/Kolkata`.
- No invented prices, stock, ratings, reviews, certifications or delivery promises.
- WhatsApp number default `917021087387`. Low-stock threshold default `3`.
- Ports: store 3000, admin 3001, API 4000, Docker PostgreSQL 5433 (a local PostgreSQL may hold 5432).
- Latest stable release of each new dependency; commit the lockfile; follow that release's own docs.
- Next.js repos: read the relevant guide in `node_modules/next/dist/docs/` before writing code.
- Commit after every task. **Never push** and never merge into `azim-store` `main` without the owner's
  approval: that branch deploys to Vercel.

## API contract

Base path `/api/v1`. JSON only, except uploads and CSV.

```ts
type ApiError = { error: { code: string; message: string; fields?: Record<string, string> } };
type Paged<T> = { items: T[]; page: number; pageSize: number; total: number }; // ?page=1&pageSize=20 (max 100)
```

Error codes: `VALIDATION` 400, `UNAUTHENTICATED` 401, `CSRF` 403, `NOT_FOUND` 404, `CONFLICT` 409,
`IN_USE` 409, `TRACKING_OFF` 409, `INSUFFICIENT_STOCK` 409, `RATE_LIMITED` 429, `INTERNAL` 500.

Every error response is sent with `Cache-Control: no-store`. One case keeps a status outside this list:
a `/media` file request whose precondition fails or whose `Range` cannot be satisfied answers 412 or 416,
with code `VALIDATION`.

### Shared types

```ts
type Id = string; // cuid
type ImageDisplay = "cover" | "photo";
type Need = "books" | "care" | "prayer" | "clothing" | "gifts";
type Audience = "myself" | "family" | "someone" | "child" | "household";
type Purpose = "everyday" | "worship" | "learning" | "gifting" | "occasion";
type StockState = "untracked" | "sold_out" | "low" | "in_stock";
type StockInfo = { state: StockState; remaining: number | null }; // remaining only when "low"
type Media = { id: Id; path: string; alt: string; width: number; height: number }; // path "/media/<uuid>.webp"
type Colour = { id: Id; name: string; hex: string }; // hex "#rrggbb"
type SizeGuide = { columns: string[]; rows: string[][] } | null;

type Category = {
  id: Id; name: string; shortName: string; slug: string; description: string;
  image: Media | null; imageDisplay: ImageDisplay; order: number; active: boolean; sizeGuide: SizeGuide;
};
type ProductImage = { id: Id; media: Media; colourId: Id | null; display: ImageDisplay; order: number };
type Variant = {
  id: Id; size: string | null; colour: Colour | null; sku: string;
  pricePaise: number | null; salePricePaise: number | null;
  lowStockThreshold: number | null; stockOnHand: number; active: boolean;
  hasHistory: boolean; // has a stock movement: it cannot be removed, nor change its size or colour
};
type Product = {
  id: Id; title: string; slug: string; description: string; categoryId: Id;
  active: boolean; featured: boolean; trackStock: boolean;
  version: number; // starts at 1; send it back to save the product, see "Product version"
  tags: string[]; needs: Need[]; audiences: Audience[]; purposes: Purpose[];
  images: ProductImage[]; variants: Variant[]; // variants in the order they were last saved in
};

// Public shapes. They never contain stockOnHand, sku, lowStockThreshold, hasHistory or version.
type PublicVariant = {
  id: Id; size: string | null; colour: Colour | null;
  pricePaise: number | null; salePricePaise: number | null; stock: StockInfo;
};
type ProductCard = {
  id: Id; title: string; slug: string; category: { slug: string; shortName: string };
  image: ProductImage | null; pricePaise: number | null; salePricePaise: number | null; // of the cheapest active variant
  hasPriceRange: boolean; stock: StockInfo; // product level, see below
};
type PublicProduct = Omit<ProductCard, "image" | "pricePaise" | "salePricePaise" | "hasPriceRange"> & {
  description: string; images: ProductImage[]; variants: PublicVariant[]; sizeGuide: SizeGuide;
};

type Link = { label: string; href: string };
type HeroContent = {
  headline: { text: string; style: "strong" | "italic" | "regular" }[];
  text: string; primary: Link; secondary: Link; rotateMs: number; // 2000..15000, default 3000
  slides: { productId: Id; fit: "cover" | "contain"; backdrop: string | null }[];
};
type SectionContent =
  | { type: "hero"; content: HeroContent }
  | { type: "category_tiles"; content: { heading: string; text: string; categoryIds: Id[] } }
  | { type: "product_row"; content: { heading: string; productIds: Id[] } }
  | { type: "collection_banner"; content: { sectionHeading: string; heading: string; text: string; button: Link; mediaIds: Id[] } } // max 5
  | { type: "promo_rows"; content: { rows: { title: string; text: string; mediaId: Id; fit: "cover" | "contain"; link: Link }[] } }
  | { type: "recommend_teaser"; content: { heading: string; text: string } }
  | { type: "feature_points"; content: { heading: string; points: { icon: "layout-grid" | "search" | "book-open-check" | "gift" | "package" | "message-circle"; title: string; text: string }[] } };
type HomeSection = SectionContent & { id: Id; order: number; active: boolean };
// Public: same union, with productIds/slides/categoryIds/mediaIds replaced by
// resolved `products: ProductCard[]`, `categories: (Category & { productCount: number })[]`, `media: Media[]`.
// The public hero resolves slides to `content.products: (ProductCard & { fit; backdrop })[]`.

type PageSlug = "about" | "contact" | "faq" | "shipping" | "returns" | "privacy" | "terms";
type Page = { slug: PageSlug; title: string; body: string /* Markdown */; active: boolean };
type Settings = {
  shopName: string; tagline: string; phone: string; whatsappNumber: string; // digits only, see below
  address: string; openingHours: string; footerBlurb: string; defaultLowStockThreshold: number;
};

type MovementReason = "opening" | "received" | "removed" | "damaged" | "correction";
type StockMovement = {
  id: Id; variantId: Id; productTitle: string; variantLabel: string; sku: string;
  reason: MovementReason; quantity: number /* signed */; balanceAfter: number;
  note: string | null; userEmail: string; createdAt: string;
};
type InventoryRow = {
  variantId: Id; productId: Id; productTitle: string; categoryName: string; variantLabel: string; sku: string;
  trackStock: boolean; stockOnHand: number; threshold: number; state: StockState;
  variantActive: boolean; productActive: boolean; pricePaise: number | null; salePricePaise: number | null;
};

type CartLine = {
  variantId: Id; quantity: number; productTitle: string; slug: string; image: ProductImage | null;
  size: string | null; colourName: string | null; unitPricePaise: number | null;
  stock: StockInfo; available: boolean;
};
type Cart = { lines: CartLine[] };
```

**Stock state:** tracking off → `untracked`; 0 → `sold_out`; `1..threshold` → `low`; above → `in_stock`.
Product level: tracking off → `untracked`; all active variants 0 → `sold_out`; any active variant
`in_stock` under its own threshold (else the default) → `in_stock`; total across active variants
`<= default threshold` → `low` (`remaining` is that total); else `in_stock`. So the product never gives
away a quantity above a variant's threshold.

**Effective price:** `salePricePaise ?? pricePaise`.

**Variant order:** a variant's place in `ProductInput.variants` is saved, and every list of variants
(admin product, inventory, public product) shows a product's variants in that order.

**WhatsApp number:** may be typed with spaces and `+ - ( ) .`; stored as 10 to 15 digits. A leading `00`
is dropped and what follows is kept as it is (`0091 70210 87387` → `917021087387`). Otherwise ten digits
get `91`, and eleven digits starting with `0` become `91` and the other ten. Ten digits starting with `0`,
or fewer than ten digits, are refused (400 `VALIDATION`, field `whatsappNumber`).

### Public endpoints (`/store`)

| Method and path | Returns |
|---|---|
| GET `/store/settings` | `Settings` without `defaultLowStockThreshold` |
| GET `/store/home` | resolved sections, active only, in order |
| GET `/store/categories` | active categories with `productCount` |
| GET `/store/categories/:slug` | category with `productCount` |
| GET `/store/colours`, `/store/sizes` | `Colour[]`, `string[]` in use; optional `?category=slug` |
| GET `/store/products` | `Paged<ProductCard>`; `q`, `category`, `size`, `colour` (id), `minPrice`, `maxPrice`, `availability=in_stock`, `sort=featured\|az\|za\|price_asc\|price_desc` |
| GET `/store/products/:slug` | `PublicProduct` |
| GET `/store/products/:slug/related` | `ProductCard[]` (max 4) |
| GET `/store/recommendation-pool` | `(ProductCard & { needs; audiences; purposes; featured })[]` |
| GET `/store/pages` | `{ slug, title }[]`, active only |
| GET `/store/pages/:slug` | `Page` |
| GET `/store/cart` | `Cart` (empty if no cookie; no row created) |
| PUT `/store/cart/lines/:variantId` `{ quantity: 0..99 }` | `Cart`; 0 removes |
| GET `/store/sitemap` | `{ products: string[]; categories: string[]; pages: string[] }` |

Cart cookie `azim_cart`: random 32 bytes, `HttpOnly`, `SameSite=Lax`, `Secure` in production, 30 days.
Cart writes require an `Origin` header listed in `ALLOWED_ORIGINS`.

`/store` allows 300 requests per minute per client address. Behind the store's proxy that address comes
from `X-Forwarded-For`, trusted only from the hops in `TRUST_PROXY` (default `loopback, uniquelocal`), so
the API is never published directly. A request whose `x-internal-key` header equals `INTERNAL_API_KEY`
(optional, at least 32 characters, server side only) skips this limit and gains nothing else.

### Admin endpoints (`/admin`)

Session cookie `azim_admin` (`HttpOnly`, `SameSite=Lax`, `Secure` in production, 7 days sliding).
Every non-GET except login needs header `x-csrf-token` equal to the session's token.

| Method and path | Body → returns |
|---|---|
| POST `/admin/auth/login` | `{ email, password }` → `{ user: { id, email }, csrfToken }` |
| POST `/admin/auth/logout` | → 204 |
| GET `/admin/auth/me` | → `{ user, csrfToken }` |
| POST `/admin/auth/password` | `{ currentPassword, newPassword }` (min 12) → 204 |
| GET, POST `/admin/users`; DELETE `/admin/users/:id` | `{ email, password }`; cannot delete yourself |
| GET, POST `/admin/categories`; PATCH, DELETE `/admin/categories/:id` | `Category` fields, `imageId` |
| PUT `/admin/categories/order` | `{ ids }` → 204 |
| GET, POST `/admin/colours`; PATCH, DELETE `/admin/colours/:id` | `{ name, hex }` |
| GET `/admin/products` | `Paged<Product>`; `q`, `categoryId`, `active` |
| GET, DELETE `/admin/products/:id` | → `Product` / 204 |
| POST `/admin/products` | `ProductInput` → 201 `Product` |
| PATCH `/admin/products/:id` | `ProductUpdate` (replaces the product) → `Product`; 409 `CONFLICT` if `version` is stale |
| PATCH `/admin/products/:id/active` | `{ active: boolean }` → `Product`; changes nothing else, needs no `version` |
| PUT `/admin/products/:id/tracking` | `{ enabled, openings: { variantId, quantity }[] }` → 204 |
| GET `/admin/media`; POST (multipart `file`, `alt`); PATCH `/:id` `{ alt }`; DELETE `/:id` | `Media` |
| GET `/admin/inventory` | `Paged<InventoryRow>`; `q`, `categoryId`, `state`, `active` (the variant flag) |
| POST `/admin/inventory/:variantId/stock` | `StockInput` → `{ stockOnHand, movement: StockMovement \| null }` |
| PATCH `/admin/inventory/:variantId` | `{ active?, lowStockThreshold? }` → `InventoryRow` |
| GET `/admin/ledger`, `/admin/ledger.csv` | `Paged<StockMovement>` / CSV; `variantId`, `productId`, `reason`, `from`, `to` (`YYYY-MM-DD`) |
| GET, POST `/admin/sections`; PATCH, DELETE `/admin/sections/:id`; PUT `/admin/sections/order` | `HomeSection` |
| GET `/admin/pages`; PUT `/admin/pages/:slug` | `Page` |
| GET, PUT `/admin/settings` | `Settings` |
| GET `/admin/dashboard` | `Dashboard` |
| GET `/admin/analytics?from&to` | `Analytics` |

```ts
type ProductInput = Omit<Product, "id" | "slug" | "trackStock" | "version" | "images" | "variants"> & {
  slug?: string; // generated from title when absent; unique
  images: { mediaId: Id; colourId: Id | null; display: ImageDisplay; order: number }[];
  variants: { id?: Id; size: string | null; colourId: Id | null; sku?: string; pricePaise: number | null;
              salePricePaise: number | null; lowStockThreshold: number | null; active: boolean }[]; // min 1
}; // stock is never set through this input
type ProductUpdate = ProductInput & { version: number }; // the version of the Product being edited
type StockInput = {
  mode: "add" | "remove" | "set"; quantity: number; // integer; add/remove >= 1, set >= 0; max 100000
  reason: MovementReason; note?: string; requestId: string; // uuid, one per user action
}; // add: opening|received|correction. remove: removed|damaged|correction. set: opening|correction.

type Dashboard = {
  activeProducts: number; activeVariants: number; unitsInStock: number;
  stockValuePaise: number; unpricedUnits: number;
  trackedCount: number;   // active variants whose stock is counted
  low: InventoryRow[]; soldOut: InventoryRow[]; // max 10 each
  lowCount: number; soldOutCount: number; recent: StockMovement[]; // 10
};
type Analytics = {
  daily: { date: string; added: number; removed: number }[]; // every day in range
  byReason: { reason: MovementReason; units: number }[];
  byCategory: { categoryName: string; added: number; removed: number }[];
  mostMoved: { variantId: Id; label: string; units: number }[];   // top 10
  notMoved: { variantId: Id; label: string; stockOnHand: number }[]; // tracked, in stock, no movement in range; max 20
};
```

**Product version:** a full save replaces everything the product form holds, so it must be made from the
current copy. `version` goes up by one on every full save, and whenever the active route, the inventory
variant PATCH (`active`, `lowStockThreshold`) or the tracking route actually changes something. Stock
movements leave it alone. A full save with an older `version` changes nothing and answers 409 `CONFLICT`:
reload the product and make the change again. The slug and variant conflicts of a save are also
`CONFLICT`, so show the response's `message`. The tracking route returns no body: reload the product after
it before saving the form.

Dashboard: `activeProducts` counts active products with at least one active variant, and `activeVariants`
the active variants of active products, tracked or not. Units in stock, stock value, unpriced units and the
low and sold-out lists and counts take tracked, active variants of active products only.
