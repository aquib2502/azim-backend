import { z } from "zod";
import { id } from "../../lib/strings.js";

export const lineParamsSchema = z.object({ variantId: id });

export const lineSchema = z.object({ quantity: z.number().int().min(0).max(99) });
