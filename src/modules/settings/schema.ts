import { z } from "zod";
import { text } from "../../lib/strings.js";
import { MAX_INT, required } from "../catalog/schema.js";

const optional = (max: number) => text.trim().max(max);

/** Stored as digits only, the form a wa.me link takes. Spaces and + - ( ) . may be typed. */
const whatsappNumber = text
  .max(40)
  .regex(/^[\d\s+().-]*$/, "Use digits only, with the country code")
  .transform((value) => value.replace(/\D/g, ""))
  // 15 is the longest an international number can be.
  .pipe(z.string().min(10, "Needs at least 10 digits").max(15, "Has too many digits"));

/** Settings of the API contract. An update replaces them all. */
export const settingsSchema = z.object({
  shopName: required(100),
  tagline: optional(200),
  phone: optional(40),
  whatsappNumber,
  address: optional(500),
  openingHours: optional(500),
  footerBlurb: optional(1000),
  defaultLowStockThreshold: z.number().int().min(0).max(MAX_INT),
});

export type Settings = z.infer<typeof settingsSchema>;
