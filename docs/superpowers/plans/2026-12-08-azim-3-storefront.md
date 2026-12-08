# Azim Storefront Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the prototype into a full store driven by the backend, in the same design.

**Architecture:** Server components fetch from the API directly; interactive parts use RTK Query through the `/api` rewrite. Existing components are changed to take data as props instead of importing `src/data`.

**Tech Stack:** Existing Next.js 16.5, React 19.3, Tailwind 4; adds Redux Toolkit + RTK Query, shadcn/ui, react-markdown, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-08-azim-commerce-design.md` §8. **Contract:** `docs/superpowers/plans/2026-12-08-azim-0-overview-and-api-contract.md`.

**Needs:** backend running and seeded; admin built (for the final check).

## Global Constraints

All constraints in the contract file apply. In addition:
- Work in `E:\azeem-ecomm\azim-store` on branch `feat/full-store`.
- Keep the tokens in `src/app/globals.css`, Newsreader and Figtree, the masthead and the arched hero. shadcn/ui components use those tokens, not shadcn's default theme.
- `next build` must succeed with the API unreachable (no build-time data fetching).
- Content refreshes within 60 s (`revalidate: 60`); product page and cart use `no-store`.
- Env: `API_URL` (server), `SITE_URL` (absolute links).

## Review Focus

1. The API is down or slow: a branded error page with retry and a WhatsApp link, never a blank screen. (S1)
2. A chosen size and colour combination that does not exist or is sold out: shown as unavailable; cannot be added or bought as in stock. (S4)
3. Titles with `&`, `#`, `?`, quotes or Urdu text, and long carts: the WhatsApp message arrives intact. (S5)
4. The owner picks 1, 3 or 6 categories or products where the design assumes 4 or 8: layout stays tidy. (S2)
5. A cart item deactivated or sold out after being added: marked, and left out of the message and total. (S5)

## File structure

```
src/lib/ api.ts (server fetch)  types.ts (contract)  money.ts  whatsapp.ts  recommend.ts
src/store/ index.ts  store-api.ts  Providers.tsx
src/components/ sections/*  product/*  cart/*  ui/ (shadcn)
src/app/ page  products/  category/[slug]/  cart/  [page]/  sitemap.ts  robots.ts  error.tsx  loading.tsx
Removed at the end: src/data/, src/lib/cart.ts, src/lib/catalog.ts, public/products/
```

---

### Task S1: API client, state, shared layout

**Interfaces — Produces:**
- `apiGet<T>(path: string, opts?: { revalidate?: number | false }): Promise<T>` — server only, 8 s timeout, `notFound()` on 404.
- `storeApi` with `getCart`, `setCartLine({ variantId, quantity })` (optimistic, rolled back on error), `getProducts(params)`, `getRecommendationPool`.
- `formatPaise(paise: number | null): string`

- [ ] **Step 1:** Create the branch. Read the Next docs on fetching, caching, rewrites and images.
- [ ] **Step 2:** Failing tests:
```ts
expect(formatPaise(9000)).toBe("₹90");
expect(formatPaise(12345050)).toBe("₹1,23,450.50");
expect(formatPaise(null)).toBe("Price on request");
// setCartLine failure restores the previous cart
```
- [ ] **Step 3:** Run → FAIL; implement; add rewrites for `/api` and `/media`; → PASS.
- [ ] **Step 4:** Navbar, footer and chat widget take settings, categories and active pages from the API. Add `error.tsx`, `loading.tsx`; the layout still renders with fallback shop details when settings fail.
- [ ] **Step 5:** Confirm `next/image` renders a `/media/...` file in `next build && next start`; if the optimizer cannot read through the rewrite, use `images.remotePatterns` with the API URL instead.
- [ ] **Step 6:** Commit `feat: connect shell to API`.

### Task S2: Home page from CMS sections

**Interfaces — Produces:** `<SectionRenderer section={PublicSection} />`; `ProductCard({ product: ProductCard, note? })` with discount (struck price, percent off) and stock message.

- [ ] **Step 1:** Failing tests: each of the seven types renders its content; an unknown type renders nothing; `percentOff(9000, 7200) === 20`; card text for `low` is "Only 3 left", `sold_out` "Sold out", `untracked` none; hero with one slide does not rotate.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Convert the existing section components to props. Category tiles keep the current mosaic only for exactly four, otherwise an even grid. Consecutive banner and promo sections share the wash background. **Step 4:** Run → PASS.
- [ ] **Step 5:** Compare screenshots at 1440 and 375 px with azim-store.vercel.app: seeded data must look the same.
- [ ] **Step 6:** Commit `feat: home page from CMS`.

### Task S3: Listing, search, filters, category pages

**Interfaces — Produces:** `parseListingParams(searchParams): ProductQuery`, `<ProductListing basePath fixedCategory? />`.

- [ ] **Step 1:** Failing tests: unknown sort or category falls back to default; negative or non-numeric price is ignored; changing a filter resets `page` to 1; params round-trip through the URL.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Server-rendered listing with the URL as the source of truth; filters for category, size, colour swatches, price, availability; sort including price; pagination (24 per page); filter sheet on mobile; existing empty state. `/category/[slug]` reuses it. Old links `/products?category=books` keep working: the seed uses those category slugs. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat: listing, filters and category pages`.

### Task S4: Product page

**Interfaces — Produces:** `selectVariant(variants, size, colourId): PublicVariant | null`, `maxQuantity(stock: StockInfo): number` (`low` → remaining, `sold_out` → 0, else 99).

- [ ] **Step 1:** Failing tests for both functions, plus: sizes with no variant in the chosen colour are disabled; quantity starts at 1 and is clamped when the selection changes; a product with a single plain variant shows no selectors.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Gallery that follows the colour, size buttons, colour swatches with names (not colour alone), size guide dialog, price with discount, stock message, related products, metadata and Product JSON-LD (price and availability only when known). **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat: product page options and stock`.

### Task S5: Cart and Buy on WhatsApp

**Interfaces — Produces:**
```ts
type MessageLine = { title: string; size: string | null; colour: string | null;
                     unitPricePaise: number | null; quantity: number; url: string };
buildWhatsAppMessage(lines: MessageLine[]): string;
buildWhatsAppUrl(number: string, message: string): string; // https://wa.me/<number>?text=<encodeURIComponent>
```

- [ ] **Step 1:** Failing tests:
```ts
expect(buildWhatsAppMessage([{ title: "Namaaz-e-Mukammal", size: null, colour: null, unitPricePaise: 9000, quantity: 2, url: "https://x/products/n" }]))
  .toBe("Assalamu alaikum, I would like to buy:\nNamaaz-e-Mukammal\nPrice: ₹90\nQuantity: 2\nTotal: ₹180\nhttps://x/products/n");
// size and colour add "Size: M" and "Colour: White" after the title
// unpriced single item: "Price: on request" and no Total line
// several items: numbered "1. <title>" blocks separated by a blank line, then "Total: ₹X";
//   with any unpriced item the last line is "Total of priced items: ₹X (others on request)"
expect(decodeURIComponent(buildWhatsAppUrl("917021087387", "A & B #1?").split("text=")[1])).toBe("A & B #1?");
```
- [ ] **Step 2:** Run → FAIL; implement; → PASS.
- [ ] **Step 3:** Product page: **Buy on WhatsApp** beside **Add to cart**, disabled until required options are chosen; sold out becomes "Ask on WhatsApp" with an enquiry message and no add button.
- [ ] **Step 4:** Drawer and `/cart` page on the server cart; unavailable lines marked and excluded from message and total; delete `src/lib/cart.ts`.
- [ ] **Step 5:** Browser check: cart survives a refresh; `Select-String -Path src -Pattern localStorage` finds nothing.
- [ ] **Step 6:** Commit `feat: server cart and WhatsApp buying`.

### Task S6: Recommendation, content pages, SEO, cleanup

**Interfaces — Produces:** `recommend(answers, pool, limit = 4): Recommendation[]` (same scoring as today, pool passed in).

- [ ] **Step 1:** Failing tests: child audience only gets child-tagged items when any exist; "all" returns at most 2 per category; sold-out items are never recommended.
- [ ] **Step 2:** Run → FAIL; implement; → PASS.
- [ ] **Step 3:** `/about`, `/contact`, `/faq`, `/shipping`, `/returns`, `/privacy`, `/terms` from the API, Markdown with raw HTML disabled; other slugs and inactive pages 404. Contact also shows settings.
- [ ] **Step 4:** `sitemap.ts`, `robots.ts`, per-page titles and social metadata.
- [ ] **Step 5:** Remove demonstration wording, `src/data/`, `src/lib/catalog.ts`, `public/products/`; update README and `PRODUCT.md`.
- [ ] **Step 6:** `npm test && npm run lint && npm run build` pass with the API stopped. Commit `feat: content pages, SEO and cleanup`.

### Task S7: Deployment files and end-to-end check

**Files:** `azim-store/Dockerfile`; in `azim-backend`: `docker-compose.prod.yml`, `docs/deployment.md`; `azim-store/e2e/flow.spec.ts`.

- [ ] **Step 1:** Compose with `db`, `api`, `store`, `admin` (build contexts are sibling folders), volumes `azim_pgdata` and `azim_uploads`, only the frontends published. Deployment guide: domains, HTTPS reverse proxy, environment, first run, redeploy, backup schedule.
- [ ] **Step 2:** Playwright flow, which is the spec's "done means": in admin create a thobe with images, sizes and colours → enter stock 5 → add it to a product row → store shows it → remove 2, store shows "Only 3 left" → remove 3, "Sold out" → deactivate, gone → ledger totals match → WhatsApp link decodes to the expected message.
- [ ] **Step 3:** Run it against the compose stack → PASS. Recreate all containers; the thobe's image still loads.
- [ ] **Step 4:** Accessibility and mobile pass on every store page; fix what is found.
- [ ] **Step 5:** Commit in each repository. Report to the owner; do not push or deploy.
