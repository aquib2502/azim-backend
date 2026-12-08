import { z } from "zod";
import { Audience, ImageDisplay, Need, Purpose } from "../../generated/prisma/enums.js";
import { pageQuery } from "../../lib/pagination.js";
import { id, text } from "../../lib/strings.js";

/** The largest value of a PostgreSQL integer column. */
export const MAX_INT = 2_147_483_647;

export const required = (max: number) => text.trim().min(1, "Required").max(max);
const slug = text.max(100).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Use lower-case letters, digits and single hyphens");
const description = text.max(20_000);
const imageDisplay = z.enum(ImageDisplay);
const position = z.number().int().min(0).max(1_000_000);

const sizeGuide = z
  .object({
    columns: z.array(text.max(100)).min(1).max(20),
    rows: z.array(z.array(text.max(100))).max(100),
  })
  .superRefine(({ columns, rows }, ctx) => {
    rows.forEach((row, index) => {
      if (row.length !== columns.length) {
        ctx.addIssue({ code: "custom", path: ["rows", index], message: "Needs one value for each column" });
      }
    });
  });

const categoryFields = {
  name: required(200),
  shortName: required(100),
  slug,
  description,
  imageId: id.nullable(),
  imageDisplay,
  order: position,
  active: z.boolean(),
  sizeGuide: sizeGuide.nullable(),
};

export const createCategorySchema = z.object({
  ...categoryFields,
  slug: slug.optional(),
  description: description.default(""),
  imageId: id.nullable().default(null),
  imageDisplay: imageDisplay.default("cover"),
  order: position.optional(),
  active: z.boolean().default(true),
  sizeGuide: sizeGuide.nullable().default(null),
});

// Built from the fields without defaults, so a field that is not sent is left alone.
export const updateCategorySchema = z.object(categoryFields).partial();

export const orderSchema = z.object({ ids: z.array(id).max(1000) });

export const hexColour = text
  .regex(/^#[0-9a-fA-F]{6}$/, "Use a colour like #1a2b3c")
  .transform((value) => value.toLowerCase());

const colourFields = { name: required(100), hex: hexColour };

export const createColourSchema = z.object(colourFields);
export const updateColourSchema = z.object(colourFields).partial();

const paise = z.number().int().min(0).max(MAX_INT).nullable();

const variantSchema = z
  .object({
    id: id.optional(),
    size: text
      .trim()
      .max(50)
      .nullable()
      .transform((value) => value || null),
    colourId: id.nullable(),
    sku: required(64).optional(),
    pricePaise: paise,
    salePricePaise: paise,
    lowStockThreshold: z.number().int().min(0).max(MAX_INT).nullable(),
    active: z.boolean(),
  })
  .superRefine(({ pricePaise, salePricePaise }, ctx) => {
    if (salePricePaise === null) return;
    const message =
      pricePaise === null
        ? "Set a price before a sale price"
        : salePricePaise >= pricePaise
          ? "Must be lower than the price"
          : null;
    if (message) ctx.addIssue({ code: "custom", path: ["salePricePaise"], message });
  });

const unique = <T>(values: T[]) => [...new Set(values)];

/**
 * ProductInput of the API contract. Every field but slug is required, because an update replaces
 * them all. There is no stock here: unknown keys such as stockOnHand are dropped.
 */
export const productSchema = z.object({
  title: required(200),
  slug: slug.optional(),
  description,
  categoryId: id,
  active: z.boolean(),
  featured: z.boolean(),
  tags: z.array(required(50)).max(50).transform(unique),
  needs: z.array(z.enum(Need)).transform(unique),
  audiences: z.array(z.enum(Audience)).transform(unique),
  purposes: z.array(z.enum(Purpose)).transform(unique),
  images: z.array(z.object({ mediaId: id, colourId: id.nullable(), display: imageDisplay, order: position })).max(50),
  variants: z.array(variantSchema).min(1, "Add at least one variant").max(100),
});

/** A save over an existing product names the version it was made from. */
export const productUpdateSchema = productSchema.extend({ version: z.number().int().min(1).max(MAX_INT) });

export const productActiveSchema = z.object({ active: z.boolean() });

export const productQuerySchema = z.object({
  ...pageQuery,
  q: text.trim().max(200).optional(),
  categoryId: id.optional(),
  active: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
});

export type CreateCategoryInput = z.infer<typeof createCategorySchema>;
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;
export type CreateColourInput = z.infer<typeof createColourSchema>;
export type UpdateColourInput = z.infer<typeof updateColourSchema>;
export type ProductInput = z.infer<typeof productSchema>;
export type ProductUpdate = z.infer<typeof productUpdateSchema>;
export type ProductQuery = z.infer<typeof productQuerySchema>;
