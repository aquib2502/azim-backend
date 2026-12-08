import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Router, type Response } from "express";
import { logger } from "../../lib/logger.js";
import { idParamsSchema } from "../../lib/strings.js";
import { validate } from "../../middleware/validate.js";
import type { AdminIdentity } from "../auth/session.js";
import { ledgerCsv } from "./ledger-csv.js";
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

/** Not under /ledger: the file name is the last part of the path. */
export const ledgerExportRoutes = Router();

ledgerExportRoutes.get("/ledger.csv", validate({ query: ledgerQuerySchema }), async (_req, res) => {
  // The whole ledger that matches: page and pageSize are accepted and ignored.
  const chunks = ledgerCsv(res.locals.input.query);
  // Read before any header is sent, so a failing query still gets an error response.
  const first = await chunks.next();

  res.attachment("stock-ledger.csv").type("text/csv; charset=utf-8");
  try {
    await pipeline(
      Readable.from(
        (async function* () {
          if (!first.done) yield first.value;
          yield* chunks;
        })(),
      ),
      res,
    );
  } catch (error) {
    // pipeline has cut the connection, so the browser sees a failed download, not a short file.
    if ((error as NodeJS.ErrnoException).code !== "ERR_STREAM_PREMATURE_CLOSE") {
      logger.error({ err: error }, "Ledger export failed");
    }
  }
});

/** Mounted under /products. */
export const trackingRoutes = Router();

trackingRoutes.put("/:id/tracking", validate({ params: idParamsSchema, body: trackingSchema }), async (_req, res) => {
  const { enabled, openings } = res.locals.input.body;
  await setTracking(res.locals.input.params.id, enabled, openings, actorId(res));
  res.status(204).end();
});
