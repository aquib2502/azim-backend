# Azim & Co. commerce platform: design

Date: 8 December 2026. Status: awaiting approval.

Items marked **(my call)** were not specified by the owner and can be changed.

## 1. Intent

The live site (azim-store.vercel.app) is a frontend-only prototype. Turn it into a full store whose
content is managed from an admin panel (CMS), with manual inventory management, and with customers
buying through a pre-written WhatsApp message. Payment gateway and courier APIs come later.

## 2. Goals, non-goals, anti-goals

**Goals**
- Store: products, titles, images, descriptions, categories, discounted prices, thobe and prayer
  cap sizes, colour chart, "Only 3 left", Buy on WhatsApp.
- Admin: CMS for all store content and home page sections, product CRUD, manual inventory with a
  full stock ledger, activate/deactivate, dashboard and analytics on inventory. shadcn/ui, black
  and white, professional.
- Backend: all data and business rules.
- Production practices throughout. No `localStorage`.

**Non-goals (this release)**
- Sales recording, orders, revenue or profit figures, purchase and supplier records.
- Payment gateway, courier APIs, checkout, customer accounts, wishlist.
- Money ledger, coupon codes, multiple warehouses, multiple languages **(my call)**.

**Anti-goals**
- Stock numbers that cannot be explained from the ledger.
- Invented prices, stock, ratings, reviews or delivery promises (existing rule in `PRODUCT.md`).
- CMS freedom that lets a page lose the current design.

## 3. Approaches considered

**Backend:** Next.js API routes, Supabase, NestJS and Express + TypeScript were considered.
The owner chose **Express + TypeScript**.

**CMS:**

| Approach | Trade-off | Result |
|---|---|---|
| **Section-based CMS in our admin** | Owner edits content, picks products, reorders and hides sections; layouts stay designed | **Chosen (my call)** |
| Free drag-and-drop page builder | Any layout; much more work and easy to break the design | Not chosen |
| Third-party headless CMS | Ready-made editor; a second admin panel and separate from inventory | Not chosen |

**Frontend state:** Redux Toolkit + RTK Query **(my call)**. Zustand + TanStack Query is lighter but
is two libraries to coordinate.

## 4. Constraints

- Node.js, Express, TypeScript; Next.js, React, shadcn/ui, TypeScript.
- Images stay on our server. No Cloudinary or other external image service.
- `azim-store` uses Next.js 16.5, React 19.3, Tailwind 4. Its `AGENTS.md` requires reading the
  bundled Next.js docs before writing code.
- This machine has Node 22, Docker and PostgreSQL 17.

## 5. Repositories

```
E:\azeem-ecomm\
  azim-store\     existing storefront, connected to the API   (port 3000)
  azim-admin\     new admin panel and CMS                     (port 3001)
  azim-backend\   new REST API and database                   (port 4000)
```

Each is its own git repository. Both frontends call the API through their own `/api` path, so
cookies stay first-party.

## 6. Backend

**Stack (my call):** Express 5, PostgreSQL 17, Prisma, Zod, Pino, Helmet, rate limiting,
Vitest + Supertest against a real test database, Docker Compose.

**Modules:** `auth`, `catalog`, `inventory`, `cms`, `media`, `analytics`, `cart`, `settings`.
Public routes under `/api/v1/store`, protected routes under `/api/v1/admin`.

### 6.1 Data model

| Record | Holds |
|---|---|
| Category | name, slug, description, image, order, active, optional size guide |
| Product | title, slug, description, category, active, tags, recommendation fields, track-stock flag |
| Colour | name, hex value |
| Variant | product, optional size, optional colour, SKU, price, discounted price, low-stock threshold, stock on hand, active |
| Image | URL path, alt text, dimensions, display style; linked to products (optionally per colour), categories and sections |
| StockMovement | variant, reason, signed quantity, balance after, note, user, time |
| HomeSection | type, content, selected products or categories, order, active |
| Page | slug, title, body, active |
| Cart + lines | anonymous visitor's cart, expires after 30 days |
| AdminUser, Session, AuditLog | login and who changed what |
| Setting | shop name, tagline, phone, WhatsApp number, address, hours, default threshold |

Every product has at least one variant. Money is stored as integer paise.

### 6.2 Pricing

A variant has a price and an optional lower discounted price. The store shows the old price struck
through, the new price and percent off. With no price it shows "Price on request".

### 6.3 Inventory and ledger

- All changes are manual, by the admin.
- Actions: add stock, remove stock, set quantity. Reasons: opening, received, removed, damaged or
  lost, correction. Optional note.
- Every change writes a ledger entry in the same transaction, with the variant row locked. Stock
  cannot go below zero.
- **Ledger entries are never edited or deleted.** Mistakes are fixed by a new correcting entry.
- **Activate/deactivate:** a switch on each inventory row (variant) and on each product. Inactive
  items are hidden from the store; stock and history are kept.
- Items with history are deactivated rather than deleted. Unused ones can be deleted.
- Switching track stock on asks for an opening quantity per variant.

### 6.4 What the website is told about stock

| Situation | Store shows |
|---|---|
| Track stock off | no stock message |
| 0 | "Sold out" (add to cart disabled; WhatsApp enquiry still available) |
| 1 up to threshold (default 3) | "Only N left" |
| above threshold | "In stock" |

The public API never exposes the exact quantity above the threshold.

### 6.5 Security

Email and password (Argon2), server-side sessions, `HttpOnly` secure cookies, CSRF protection,
login rate limiting. One admin role; first account created by script; no public sign-up
**(my call)**. Uploads restricted by type and size. Secrets in environment variables.

### 6.6 Images and Docker

Uploads are saved on the server in a folder mounted as a named Docker volume, and the database is
on its own named volume, so both survive redeployment. The database stores relative paths. Uploads
are resized, converted to WebP and given unique names **(my call)**. A backup and restore script
covers both volumes, since `docker compose down -v` or server failure would lose them **(my call)**.

### 6.7 Later integrations

Orders, payments and courier shipments can be added as new modules that write stock movements.
Nothing is built for them now.

## 7. Admin panel

Next.js, shadcn/ui, Redux Toolkit + RTK Query, React Hook Form + Zod, shadcn charts. Black, white
and greys; colour only for warnings and errors **(my call)**. Works on a phone.

| Screen | Contents |
|---|---|
| Login | email, password |
| Dashboard | product and variant counts, units in stock, stock value at selling price (priced items only), low and sold-out lists, recent stock changes |
| Analytics | units added and removed over time, by reason and category; items with most movement and no movement; date range |
| Inventory | every variant with stock, status and active switch; add, remove, set quantity |
| Ledger | all movements, filters, CSV export |
| Products | create, edit, delete or deactivate; title, description, images, price, discount, size and colour variants |
| Categories, Colours | full CRUD, size guides |
| Home page | section list: add, edit, reorder, activate, deactivate (see 7.1) |
| Pages | about, contact, FAQ, shipping, returns, privacy, terms |
| Media | upload, reuse and delete unused images |
| Settings | shop details, WhatsApp number, header and footer text, threshold, accounts |

Lists have pagination, loading, empty and error states. Destructive actions ask for confirmation.

### 7.1 Home page sections

These match what the site has today. Each can be edited, reordered and switched on or off.

| Section type | Editable |
|---|---|
| Hero carousel | headline lines, text, two buttons, slides (which products, order, image fit, backdrop), rotation speed |
| Category tiles | heading, text, which categories, order |
| Product row (today "Featured products") | heading, which products, order |
| Collection banner (today the Books panel) | heading, text, button, cover images |
| Promo rows | title, text, image, link, button label |
| Recommendation teaser | heading, text |
| Feature points (today "Finding what you need") | heading, icon, title, text |

More product rows, banners and promo rows can be added. Saved changes go live; there is no
draft-and-publish step **(my call)**. The recommendation quiz questions stay in code **(my call)**.

## 8. Storefront

Built out into a full store in the current design: olive, ivory and brass, Newsreader and Figtree,
centred masthead, arched hero. shadcn/ui components are themed to match.

### 8.1 Pages

| Page | State |
|---|---|
| Home | exists; rendered from CMS sections |
| Recommendation quiz, chat button | exist; connected to the API |
| All products | exists; add price, size, colour and availability filters, price sorting, pagination |
| Category pages | new |
| Product page | exists; add gallery, size, colour swatches, size guide, discount, stock message, WhatsApp |
| Cart | drawer exists; full page is new |
| About, contact, FAQ, shipping, returns, privacy, terms | new; content from the CMS, nothing invented |

All pages get loading, empty and error states, mobile layouts, accessibility checks, titles,
sitemap and product structured data. "Demonstration" wording is removed.

### 8.2 Buy on WhatsApp

- Quantity starts at 1. Size and colour are chosen where the product has them.
- **Buy on WhatsApp** opens a chat with the shop's number (+91 70210 87387, editable in settings)
  with the message already written. The customer presses send.
- Nothing is saved as an order and stock does not change.
- The cart has the same button and lists every item **(my call)**.

```
Assalamu alaikum, I would like to buy:
Namaaz-e-Mukammal
Price: ₹90
Quantity: 2
Total: ₹180
<product link>
```

Size and colour lines appear when they apply. An unpriced product says "Price: on request".

### 8.3 Behaviour

- Data comes from the API. CMS changes appear within 60 seconds; stock and price on the product
  page are always fresh **(my call)**.
- Cart is saved on the server against an anonymous `HttpOnly` cookie, replacing `localStorage`.

## 9. Data migration

A seed script imports the existing 4 categories, 25 products, images, home page sections and text,
so the site looks the same on day one. It adds an empty Thobes category. Only the 3 known prices
are imported. Products start with track stock off so nothing shows "Sold out" before quantities
are entered **(my call)**.

## 10. Quality

- Inventory, ledger and auth rules are written test-first, including two simultaneous removals of
  the last piece.
- Each frontend gets type check, lint, build and a browser walkthrough.
- Done means: create a thobe with images, sizes and colours; enter stock; place it in a home page
  section; see it on the store; reduce stock to see "Only 3 left" then "Sold out"; deactivate it
  and see it disappear; the ledger explains every unit; images survive a redeploy.

## 11. Delivery order

1. Backend foundation: project, database, Docker, login.
2. Catalogue, media and CMS APIs; seed import.
3. Inventory and ledger APIs.
4. Admin: login, products, categories, media, inventory, ledger.
5. Admin: home page and pages CMS, dashboard, analytics.
6. Storefront: API connection, CMS sections, product options, cart, WhatsApp, new pages.
7. Hardening, backup and restore, documentation, deployment guide.

The current Vercel site stays as it is until the new backend is hosted. Hosting is a separate
decision.

## 12. Left to the builder

Endpoint shapes, folder details, component layout, chart choices, test organisation.

## 13. Needed from the owner before launch

Real prices, thobe and cap details and photos, colour list, size measurements, opening stock,
page wording, server and domain.
