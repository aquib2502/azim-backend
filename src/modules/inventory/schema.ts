import { z } from "zod";
import { MovementReason } from "../../generated/prisma/enums.js";
import { pageQuery } from "../../lib/pagination.js";
import { id, text } from "../../lib/strings.js";
import { MAX_INT } from "../catalog/schema.js";
import { STOCK_STATES } from "./stock-status.js";

/** The most one change or opening may name. */
const quantity = z.number().int().min(0).max(100_000);

const MODES = ["add", "remove", "set"] as const;

const REASONS: Record<(typeof MODES)[number], readonly MovementReason[]> = {
  add: ["opening", "received", "correction"],
  remove: ["removed", "damaged", "correction"],
  set: ["opening", "correction"],
};

export const stockSchema = z
  .object({
    mode: z.enum(MODES),
    quantity,
    reason: z.enum(MovementReason),
    note: text.trim().max(500).optional(),
    // One spelling per uuid, or a retry in capitals would count as a new request.
    requestId: z.uuid().transform((value) => value.toLowerCase()),
  })
  .superRefine(({ mode, quantity, reason }, ctx) => {
    if (mode !== "set" && quantity < 1) {
      ctx.addIssue({ code: "custom", path: ["quantity"], message: "Must be at least 1" });
    }
    if (!REASONS[mode].includes(reason)) {
      ctx.addIssue({ code: "custom", path: ["reason"], message: `Use one of: ${REASONS[mode].join(", ")}` });
    }
  });

export const trackingSchema = z.object({
  enabled: z.boolean(),
  openings: z.array(z.object({ variantId: id, quantity })).max(100),
});

export const variantParamsSchema = z.object({ variantId: id });

export const updateVariantSchema = z
  .object({
    active: z.boolean().optional(),
    lowStockThreshold: z.number().int().min(0).max(MAX_INT).nullable().optional(),
  })
  .refine(
    ({ active, lowStockThreshold }) => active !== undefined || lowStockThreshold !== undefined,
    "Send active or lowStockThreshold",
  );

export const inventoryQuerySchema = z.object({
  ...pageQuery,
  q: text.trim().max(200).optional(),
  categoryId: id.optional(),
  state: z.enum(STOCK_STATES).optional(),
  active: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
});

// Years outside these have no use here and the database cannot compare them all.
export const day = z.iso.date().refine((value) => value >= "1000", "Use a date like 2026-01-31");

export const ledgerQuerySchema = z
  .object({
    ...pageQuery,
    variantId: id.optional(),
    productId: id.optional(),
    reason: z.enum(MovementReason).optional(),
    from: day.optional(),
    to: day.optional(),
  })
  .superRefine(({ from, to }, ctx) => {
    if (from && to && from > to) {
      ctx.addIssue({ code: "custom", path: ["to"], message: "Must not be before from" });
    }
  });

export type StockInput = z.infer<typeof stockSchema>;
export type TrackingInput = z.infer<typeof trackingSchema>;
export type UpdateVariantInput = z.infer<typeof updateVariantSchema>;
export type InventoryQuery = z.infer<typeof inventoryQuerySchema>;
export type LedgerQuery = z.infer<typeof ledgerQuerySchema>;
