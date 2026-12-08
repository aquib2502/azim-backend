import { z } from "zod";
import { pageQuery } from "../../lib/pagination.js";
import { id, text } from "../../lib/strings.js";
import { MAX_INT } from "../catalog/schema.js";

/** A filter form sends "" for a field left empty, which means the filter is not wanted. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === "" ? undefined : value), schema.optional());

// Digits only: Number() would also take "1e3", "0x10" and " ".
const paise = text
  .regex(/^\d{1,10}$/, "Use a whole number of paise")
  .transform(Number)
  .pipe(z.number().max(MAX_INT));

export const slugParamsSchema = z.object({ slug: id });

export const inCategoryQuerySchema = z.object({ category: optional(id) });

export const listingQuerySchema = z.object({
  page: pageQuery.page,
  pageSize: pageQuery.pageSize.default(24),
  q: optional(text.trim().max(200)),
  category: optional(id),
  size: optional(text.max(50)),
  colour: optional(id),
  minPrice: optional(paise),
  maxPrice: optional(paise),
  availability: optional(z.literal("in_stock")),
  sort: optional(z.enum(["featured", "az", "za", "price_asc", "price_desc"])),
});

export type ListingQuery = z.infer<typeof listingQuerySchema>;
