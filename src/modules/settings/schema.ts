import { z } from "zod";
import { text } from "../../lib/strings.js";
import { MAX_INT, required } from "../catalog/schema.js";

const optional = (max: number) => text.trim().max(max);

/**
 * The shop is in India: ten digits are a number without its country code, and so is an eleven-digit
 * number that starts with the trunk 0. A number dialled with 00 in front already has its code.
 */
function toInternational(typed: string, ctx: z.RefinementCtx): string {
  const dialled = typed.replace(/\D/g, "");
  const complete = dialled.startsWith("00");
  const digits = complete ? dialled.slice(2) : dialled;

  const refuse = (message: string) => {
    ctx.addIssue({ code: "custom", message });
    return z.NEVER;
  };
  if (digits.length < 10) return refuse("Needs at least 10 digits");
  // 15 is the longest an international number can be.
  if (digits.length > 15) return refuse("Has too many digits");
  if (complete) return digits;

  if (digits.length === 10) {
    return digits.startsWith("0") ? refuse("A 10-digit number cannot start with 0") : `91${digits}`;
  }
  if (digits.length === 11 && digits.startsWith("0")) return `91${digits.slice(1)}`;
  return digits;
}

/** Stored as digits only, the form a wa.me link takes. Spaces and + - ( ) . may be typed. */
const whatsappNumber = text
  .max(40)
  .regex(/^[\d\s+().-]*$/, "Use digits only, with the country code")
  .transform(toInternational);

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
