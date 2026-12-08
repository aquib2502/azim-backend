# Azim Backend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The REST API and database behind the Azim store and admin.

**Architecture:** One Express app split into modules, each with `routes.ts` (HTTP), `schema.ts` (Zod) and `service.ts` (rules and Prisma). Stock changes go through a single function that locks the row and writes the ledger in one transaction.

**Tech Stack:** Express 5, TypeScript, PostgreSQL 17, Prisma, Zod, Pino, Helmet, express-rate-limit, argon2, multer, sharp, Vitest, Supertest, Docker Compose.

**Spec:** `docs/superpowers/specs/2026-12-08-azim-commerce-design.md`. **Contract:** `docs/superpowers/plans/2026-12-08-azim-0-overview-and-api-contract.md` (types, routes, error codes, Global Constraints).

## Global Constraints

All constraints in the contract file apply. In addition:
- Work in `E:\azeem-ecomm\azim-backend` (new git repository).
- Tests run against a real PostgreSQL database `azim_test`, never mocks of Prisma.
- Every admin write records an `AuditLog` row (user, action, entity, entity id).
- Secrets only from environment variables, validated at startup.

## Review Focus

1. The same stock form submitted twice (double click, retry): stock changes once. (B5)
2. Editing a product that has stock history, removing a variant row: refused with `IN_USE`, history intact. (B3)
3. A sale price equal to or above the price, a negative or fractional paise or quantity: `VALIDATION`. (B3, B5)
4. A renamed non-image or an SVG uploaded as an image: rejected, nothing written to disk. (B4)
5. CSV export of a note beginning with `=`, `+`, `-` or `@`: opens as text in a spreadsheet. (B7)

## File structure

```
azim-backend/
  docker-compose.yml  Dockerfile  .env.example  README.md
  prisma/ schema.prisma  migrations/  seed/{index.ts,data.ts,images/}
  scripts/ create-admin.ts  backup.sh  restore.sh
  src/
    server.ts app.ts
    config/env.ts
    lib/ prisma.ts logger.ts errors.ts pagination.ts slug.ts audit.ts dates.ts
    middleware/ auth.ts csrf.ts origin.ts validate.ts error.ts
    modules/<auth|users|catalog|media|inventory|cms|settings|analytics|store|cart>/{routes,schema,service}.ts
  tests/ setup.ts helpers.ts <module>.test.ts
```

---

### Task B1: Project foundation

**Files:** Create `package.json`, `tsconfig.json`, `vitest.config.ts`, `docker-compose.yml`, `.env.example`, `.gitignore`, `src/{server,app}.ts`, `src/config/env.ts`, `src/lib/{prisma,logger,errors}.ts`, `src/middleware/{error,validate}.ts`, `tests/{setup,health.test}.ts`, `docs/` (copy of spec and plans).

**Interfaces — Produces:**
- `createApp(): express.Express`
- `env`: `{ NODE_ENV, PORT, DATABASE_URL, UPLOAD_DIR, ALLOWED_ORIGINS: string[] }`
- `class AppError extends Error { constructor(code: ErrorCode, message: string, fields?: Record<string,string>) }`; status comes from the code table.
- `validate({ body?, query?, params? }: ZodSchemas): RequestHandler`; parsed values on `res.locals.input`.

- [ ] **Step 1:** `git init`; install dependencies; scripts `dev` (tsx watch), `build` (tsc), `start`, `test` (vitest run), `typecheck`, `lint`.
- [ ] **Step 2:** `docker-compose.yml` service `db` (postgres:17, port `5433:5432`, volume `azim_pgdata`, healthcheck, creates `azim` and `azim_test`).
- [ ] **Step 3:** Failing test:
```ts
it("reports health with database", async () => {
  const res = await request(createApp()).get("/api/v1/health");
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ status: "ok" });
});
it("returns the error shape for unknown routes", async () => {
  const res = await request(createApp()).get("/api/v1/nope");
  expect(res.status).toBe(404);
  expect(res.body.error.code).toBe("NOT_FOUND");
});
```
- [ ] **Step 4:** `docker compose up -d db && npm test` → FAIL.
- [ ] **Step 5:** Implement. Helmet, JSON limit 1 MB, pino-http with cookies redacted; the error handler maps `AppError`, Zod and Prisma unique violations (`CONFLICT`); unknown errors give 500 with no internals.
- [ ] **Step 6:** `npm test && npm run typecheck` → PASS.
- [ ] **Step 7:** Commit `chore: backend foundation`.

### Task B2: Database schema and admin login

**Files:** Create `prisma/schema.prisma` + migration, `src/modules/{auth,users}/`, `src/middleware/{auth,csrf}.ts`, `src/lib/audit.ts`, `scripts/create-admin.ts`, `tests/{helpers.ts,auth.test.ts}`.

**Interfaces — Produces:**
- Prisma models (whole schema in this task, so later tasks only query it):

| Model | Fields beyond `id`, `createdAt`, `updatedAt` |
|---|---|
| AdminUser | email unique, passwordHash |
| Session | tokenHash unique, csrfToken, userId, expiresAt |
| AuditLog | userId, action, entity, entityId |
| Media | path unique, alt, width, height |
| Category | name, shortName, slug unique, description, imageId?, imageDisplay, order, active, sizeGuide Json? |
| Colour | name unique, hex |
| Product | title, slug unique, description, categoryId, active, featured, trackStock default false, tags[], needs[], audiences[], purposes[], minPricePaise? |
| ProductImage | productId, mediaId, colourId?, display, order |
| Variant | productId, size?, colourId?, sku unique, pricePaise?, salePricePaise?, lowStockThreshold?, stockOnHand default 0, active |
| StockMovement | variantId, reason enum, quantity, balanceAfter, note?, userId, requestId unique; no updatedAt |
| HomeSection | type enum, content Json, order, active |
| Page | slug unique, title, body, active |
| Setting | single row id `"shop"`, fields of `Settings` |
| Cart | tokenHash unique, expiresAt |
| CartLine | cartId, variantId, quantity; unique(cartId, variantId) |

- Hand-added migration SQL: `UNIQUE NULLS NOT DISTINCT ("productId","size","colourId")` on Variant; `CHECK ("stockOnHand" >= 0)`; a trigger that raises on `UPDATE` or `DELETE` of StockMovement.
- `requireAdmin: RequestHandler` sets `res.locals.user`; `requireCsrf: RequestHandler`.
- `audit(tx, userId, action, entity, entityId): Promise<void>`
- Test helpers: `resetDb()` (TRUNCATE all), `adminAgent(): Promise<{ get, post, patch, put, delete, userId }>` with cookie and CSRF header already set.

- [ ] **Step 1:** Failing tests in `auth.test.ts`:
```ts
// login ok
expect(res.status).toBe(200);
expect(res.headers["set-cookie"][0]).toMatch(/azim_admin=.+HttpOnly.+SameSite=Lax/i);
expect(res.body.csrfToken).toBeTypeOf("string");
// wrong password and unknown email give the same answer
expect(wrongPw.body).toEqual(unknownEmail.body); expect(wrongPw.status).toBe(401);
// protected route without cookie → 401; with cookie, POST without x-csrf-token → 403 CSRF
// after logout, GET /admin/auth/me → 401
// 11th failed login within 15 minutes → 429 RATE_LIMITED
// changing password ends the user's other sessions
// deleting your own account → 409 CONFLICT
```
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. argon2id; session token random 32 bytes stored as SHA-256; sliding 7-day expiry; same hash-verify time for unknown email.
- [ ] **Step 4:** `npm run admin:create -- <email>` prompts for a password of 12+ characters, never takes it as an argument.
- [ ] **Step 5:** Test that updating or deleting a StockMovement through Prisma rejects. Run all → PASS.
- [ ] **Step 6:** Commit `feat: schema and admin authentication`.

### Task B3: Categories, colours, products

**Files:** Create `src/modules/catalog/`, `src/lib/{slug,pagination}.ts`, `tests/catalog.test.ts`.

**Interfaces — Produces:**
- Admin category, colour and product routes from the contract.
- `createProduct(input: ProductInput, userId): Promise<Product>`, `updateProduct(id, input, userId)`, `deleteProduct(id, userId)`
- `recomputeMinPrice(tx, productId): Promise<void>` — minimum effective price over active variants, else null.
- `slugify(text: string): string`; duplicates get `-2`, `-3`.
- Test helper `makeProduct(overrides?: Partial<ProductInput>): Promise<Product>` (creates a category if none given, one variant).

- [ ] **Step 1:** Failing tests:
```ts
// product without variants → 400
// salePricePaise >= pricePaise → 400 with fields["variants.0.salePricePaise"]
// salePricePaise without pricePaise → 400; pricePaise -1 or 10.5 → 400
// two variants with the same size and colour → 409
// same title twice → slugs "namaz-guide", "namaz-guide-2"
// minPricePaise equals the cheapest active effective price after create and update
// deleting a category that has products → 409 IN_USE; a colour used by a variant → 409 IN_USE
// product input containing stockOnHand leaves stock unchanged
// removing a variant that has movements, or deleting its product → 409 IN_USE, rows still present
// product and variants without history → deleted
```
For the history tests insert a StockMovement row directly with Prisma.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. SKU generated as `AZ-<6 base32>` when absent. Cart lines are removed with a deleted variant.
- [ ] **Step 4:** Run → PASS. Commit `feat: catalogue management`.

### Task B4: Media uploads

**Files:** Create `src/modules/media/`, `tests/media.test.ts`; static `/media` route in `app.ts`.

**Interfaces — Produces:** `saveImage(buffer: Buffer, alt: string): Promise<Media>`; `findUsage(mediaId): Promise<string[]>` (categories, products, section content `mediaIds` and promo row `mediaId`).

- [ ] **Step 1:** Failing tests (temporary `UPLOAD_DIR` per run):
```ts
// 3000x1500 PNG → 201, width 2000, height 1000, path matches /^\/media\/[0-9a-f-]{36}\.webp$/, file exists
// GET path → 200, content-type image/webp, cache-control contains "max-age=31536000" and "immutable"
// text file named x.jpg → 400; SVG → 400; upload dir stays empty
// over 8 MB → 400
// DELETE media used by a product → 409 IN_USE; unused → 204 and file removed
// unauthenticated upload → 401
```
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement: multer memory storage; accept JPEG, PNG, WebP as detected by sharp, not by name; auto-rotate, strip metadata, max edge 2000, WebP quality 82. Helmet must allow the store origin to load `/media` (`Cross-Origin-Resource-Policy: cross-origin` on that route).
- [ ] **Step 4:** Run → PASS. Commit `feat: image uploads`.

### Task B5: Inventory and ledger

**Files:** Create `src/modules/inventory/{routes,schema,service,stock-status}.ts`, `src/lib/dates.ts`, `tests/{inventory,stock-status}.test.ts`.

**Interfaces — Produces:**
- `stockStatus(trackStock: boolean, onHand: number, threshold: number): StockInfo`
- `applyStock(variantId: string, input: StockInput, userId: string): Promise<{ stockOnHand: number; movement: StockMovement | null }>`
- `setTracking(productId, enabled, openings, userId): Promise<void>`
- Inventory, ledger (JSON) and tracking routes.

- [ ] **Step 1:** Failing tests:
```ts
expect(stockStatus(false, 0, 3)).toEqual({ state: "untracked", remaining: null });
expect(stockStatus(true, 0, 3)).toEqual({ state: "sold_out", remaining: null });
expect(stockStatus(true, 3, 3)).toEqual({ state: "low", remaining: 3 });
expect(stockStatus(true, 4, 3)).toEqual({ state: "in_stock", remaining: null });

// add 10 received → onHand 10, one movement quantity +10 balanceAfter 10
// remove 4 damaged → 6, movement -4; set 12 correction → movement +6
// set to current value → movement null, no new row
// remove more than on hand → 409 INSUFFICIENT_STOCK, no row
// reason not allowed for mode, quantity 0 or 1.5 for add → 400
// tracking off → 409 TRACKING_OFF
// enabling tracking without an opening for every variant → 400; with them → "opening" movements
// same requestId twice → second returns the first result, one row

const results = await Promise.allSettled([
  applyStock(v, { mode: "remove", quantity: 1, reason: "removed", requestId: randomUUID() }, u),
  applyStock(v, { mode: "remove", quantity: 1, reason: "removed", requestId: randomUUID() }, u),
]); // starting stock 1
expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
expect((await getVariant(v)).stockOnHand).toBe(0);
// invariant after all of the above: sum(movement.quantity) === stockOnHand
```
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Inside one transaction: `SELECT ... FOR UPDATE` on the variant, then check `requestId`, compute the delta, update, insert movement, audit.
- [ ] **Step 4:** Add inventory list filters, `PATCH` active and threshold, ledger filters with `from`/`to` as whole Kolkata days; test that 23:30 IST falls on that IST date.
- [ ] **Step 5:** Run → PASS. Commit `feat: manual inventory and stock ledger`.

### Task B6: CMS and settings

**Files:** Create `src/modules/{cms,settings}/`, `tests/cms.test.ts`.

**Interfaces — Produces:** admin section, page and settings routes; `sectionSchema` (Zod discriminated union matching `SectionContent`); `resolveHome(): Promise<PublicSection[]>`.

- [ ] **Step 1:** Failing tests:
```ts
// each of the 7 section types saves and reads back; wrong content for a type → 400
// reorder changes public order; inactive section is absent publicly
// inactive or deleted products are dropped from slides and rows, in the chosen order
// a section with nothing left to show (no slides, products, categories, rows) is omitted, not an error
// link href must start with "/", "#", "https://", "tel:" or "mailto:"; "javascript:alert(1)" → 400
// whatsappNumber "+91 70210 87387" is stored as "917021087387"; fewer than 10 digits → 400
// page slugs outside the seven → 404; inactive page → public 404
```
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat: CMS sections, pages and settings`.

### Task B7: Dashboard, analytics, CSV

**Files:** Create `src/modules/analytics/`, extend `inventory/routes.ts` with `/ledger.csv`, `tests/analytics.test.ts`.

**Interfaces — Produces:** `getDashboard(): Promise<Dashboard>`, `getAnalytics(from: string, to: string): Promise<Analytics>`, `toCsvCell(value: unknown): string`.

- [ ] **Step 1:** Failing tests:
```ts
// stockValuePaise = sum(effective price × onHand); unpriced units counted separately
// untracked and inactive items excluded from every figure
// daily has one entry per day in range including zero days
// range over 366 days or from > to → 400
expect(toCsvCell("=1+1")).toBe("\"'=1+1\"");
expect(toCsvCell('say "hi"')).toBe('"say ""hi"""');
expect(toCsvCell(-4)).toBe("-4"); // numbers are not escaped
```
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement; CSV streams all matching rows with a UTF-8 BOM. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat: inventory analytics and ledger export`.

### Task B8: Public store and cart APIs

**Files:** Create `src/modules/{store,cart}/`, `src/middleware/origin.ts`, `tests/{store,cart}.test.ts`.

**Interfaces — Consumes:** `stockStatus`, `resolveHome`. **Produces:** every `/store` route in the contract.

- [ ] **Step 1:** Failing tests:
```ts
// no public response contains "stockOnHand", "sku" or "lowStockThreshold"
//   (walk every GET /store route and assert on the JSON text)
// 50 units → { state: "in_stock", remaining: null }
// inactive product, variant or category → absent from list, detail (404), related, cart availability
// q="namaz guide" needs every word, across title, description, category name and tags
// filters: size, colour, price range on effective price, availability=in_stock (untracked counts as available)
// price_asc and price_desc put unpriced products last; featured is the default
// GET cart without cookie → { lines: [] } and no Cart row
// PUT line creates cart and cookie; quantity 0 removes; 100 → 400; unknown variant → 404
// PUT with a foreign Origin → 403
// quantity above remaining low stock is capped to remaining
// a sold-out or deactivated line stays listed with available: false
```
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement; rate limit `/store` at 300 requests per minute per IP and set `trust proxy` for the frontend proxies. Purge expired carts and sessions daily.
- [ ] **Step 4:** Run → PASS. Commit `feat: public store and cart APIs`.

### Task B9: Seed import, Docker image, backups

**Files:** Create `prisma/seed/{index.ts,data.ts,images/}`, `Dockerfile`, `.dockerignore`, `scripts/{backup,restore}.sh`, `README.md`, `tests/seed.test.ts`; extend `docker-compose.yml` with `api`.

**Interfaces — Consumes:** `saveImage`, `createProduct`, section and settings services. **Produces:** `runSeed(): Promise<void>`, safe to run twice.

- [ ] **Step 1:** Copy `azim-store/src/data/*` into `seed/data.ts` and `public/products/*` into `seed/images/`. Section text comes verbatim from `HeroSection.tsx`, `HeroShowcase.tsx` (slides, fits, backdrops), `CategorySection.tsx`, `FeaturedProducts.tsx`, `CollectionsSection.tsx`, `RecommendTeaser.tsx`, `WhyShop.tsx`, `Footer.tsx`.
- [ ] **Step 2:** Failing test:
```ts
await runSeed(); await runSeed();
// 5 categories (4 + empty "Thobes"), 25 products, each with 1 variant, trackStock false
// priced products: exactly namaaz 9000, yaseen 5000, chahal 12000
// home order: hero, category_tiles, product_row, collection_banner, promo_rows, recommend_teaser, feature_points
// 7 pages, all inactive with empty body
// settings.whatsappNumber "917021087387", defaultLowStockThreshold 3
```
- [ ] **Step 3:** Run → FAIL; implement; run → PASS. A second run changes nothing, so owner edits are never overwritten.
- [ ] **Step 4:** Multi-stage Dockerfile, non-root user, runs `prisma migrate deploy` then the server, healthcheck. Compose `api` mounts volume `azim_uploads` at `/data/uploads` (owned by that user).
- [ ] **Step 5:** `backup.sh <dir>` writes `pg_dump -Fc` and a tar of the uploads volume; `restore.sh <dir>` restores both.
- [ ] **Step 6:** Verify persistence: `docker compose up -d --build`, seed, then `docker compose up -d --build --force-recreate api`; a seeded image URL still returns 200 and the product count is unchanged. Run `backup.sh`, restore into a fresh compose project, check the same.
- [ ] **Step 7:** README: setup, environment variables, create admin, seed, backup, restore, and a warning that `docker compose down -v` deletes all data.
- [ ] **Step 8:** `npm test && npm run typecheck && npm run lint && npm run build` → PASS. Commit `feat: seed data, Docker image and backups`.
