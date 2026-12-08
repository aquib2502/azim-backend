import { Router, type Response } from "express";
import { idParamsSchema } from "../../lib/strings.js";
import { validate } from "../../middleware/validate.js";
import type { AdminIdentity } from "../auth/session.js";
import {
  inventoryQuerySchema,
  ledgerQuerySchema,
  stockSchema,
  trackingSchema,
  updateVariantSchema,
  variantParamsSchema,
} from "./schema.js";
import { applyStock, listInventory, listLedger, setTracking, updateVariant } from "./service.js";

// All mounted behind requireAdmin and requireCsrf.

const actorId = (res: Response) => (res.locals.user as AdminIdentity).id;

export const inventoryRoutes = Router();

inventoryRoutes.get("/", validate({ query: inventoryQuerySchema }), async (_req, res) => {
  res.json(await listInventory(res.locals.input.query));
});

inventoryRoutes.post(
  "/:variantId/stock",
  validate({ params: variantParamsSchema, body: stockSchema }),
  async (_req, res) => {
    res.json(await applyStock(res.locals.input.params.variantId, res.locals.input.body, actorId(res)));
  },
);

inventoryRoutes.patch(
  "/:variantId",
  validate({ params: variantParamsSchema, body: updateVariantSchema }),
  async (_req, res) => {
    res.json(await updateVariant(res.locals.input.params.variantId, res.locals.input.body, actorId(res)));
  },
);

export const ledgerRoutes = Router();

ledgerRoutes.get("/", validate({ query: ledgerQuerySchema }), async (_req, res) => {
  res.json(await listLedger(res.locals.input.query));
});

/** Mounted under /products. */
export const trackingRoutes = Router();

trackingRoutes.put("/:id/tracking", validate({ params: idParamsSchema, body: trackingSchema }), async (_req, res) => {
  const { enabled, openings } = res.locals.input.body;
  await setTracking(res.locals.input.params.id, enabled, openings, actorId(res));
  res.status(204).end();
});
