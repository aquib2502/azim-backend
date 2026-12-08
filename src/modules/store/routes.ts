import { Router } from "express";
import { validate } from "../../middleware/validate.js";
import { cartRoutes } from "../cart/routes.js";
import { findPublicCategories } from "../catalog/public.js";
import { resolveHome } from "../cms/home.js";
import { getPublicPage, listPublicPages } from "../cms/service.js";
import { getPublicSettings } from "../settings/service.js";
import { inCategoryQuerySchema, listingQuerySchema, slugParamsSchema } from "./schema.js";
import {
  coloursInUse,
  getStoreCategory,
  getStoreProduct,
  listStoreProducts,
  recommendationPool,
  relatedProducts,
  sitemap,
  sizesInUse,
} from "./service.js";

// Everything under /api/v1/store. No login: whoever calls, and whatever they send, is a stranger.
// A GET neither writes a row nor sets a cookie.
export const storeRoutes = Router();

storeRoutes.use("/cart", cartRoutes);

storeRoutes.get("/settings", async (_req, res) => {
  res.json(await getPublicSettings());
});

storeRoutes.get("/home", async (_req, res) => {
  res.json(await resolveHome());
});

storeRoutes.get("/categories", async (_req, res) => {
  res.json(await findPublicCategories());
});

storeRoutes.get("/categories/:slug", validate({ params: slugParamsSchema }), async (_req, res) => {
  res.json(await getStoreCategory(res.locals.input.params.slug));
});

storeRoutes.get("/colours", validate({ query: inCategoryQuerySchema }), async (_req, res) => {
  res.json(await coloursInUse(res.locals.input.query.category));
});

storeRoutes.get("/sizes", validate({ query: inCategoryQuerySchema }), async (_req, res) => {
  res.json(await sizesInUse(res.locals.input.query.category));
});

storeRoutes.get("/products", validate({ query: listingQuerySchema }), async (_req, res) => {
  res.json(await listStoreProducts(res.locals.input.query));
});

storeRoutes.get("/products/:slug", validate({ params: slugParamsSchema }), async (_req, res) => {
  res.json(await getStoreProduct(res.locals.input.params.slug));
});

storeRoutes.get("/products/:slug/related", validate({ params: slugParamsSchema }), async (_req, res) => {
  res.json(await relatedProducts(res.locals.input.params.slug));
});

storeRoutes.get("/recommendation-pool", async (_req, res) => {
  res.json(await recommendationPool());
});

storeRoutes.get("/pages", async (_req, res) => {
  res.json(await listPublicPages());
});

storeRoutes.get("/pages/:slug", validate({ params: slugParamsSchema }), async (_req, res) => {
  res.json(await getPublicPage(res.locals.input.params.slug));
});

storeRoutes.get("/sitemap", async (_req, res) => {
  res.json(await sitemap());
});
