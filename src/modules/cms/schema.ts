import { z } from "zod";
import { id, text } from "../../lib/strings.js";
import { hexColour, required } from "../catalog/schema.js";

const heading = required(200);
const body = text.max(2000);
const fit = z.enum(["cover", "contain"]);

// Only these schemes: a javascript: or data: link in the CMS would run in the visitor's browser.
// A "/" link stays on the store: browsers read "//host" as another host, read "\" as "/" and drop
// tabs and line breaks, so none of those may appear.
const href = text
  .trim()
  .max(500)
  .regex(/^(\/(?!\/)|#|https:\/\/|tel:|mailto:)/, 'Start with "/", "#", "https://", "tel:" or "mailto:"')
  // eslint-disable-next-line no-control-regex
  .refine((value) => !/[\u0000-\u001f\u007f\\]/.test(value), "Must not contain backslashes or control characters");
const link = z.object({ label: required(100), href });

const hero = z.object({
  headline: z.array(z.object({ text: required(200), style: z.enum(["strong", "italic", "regular"]) })).max(6),
  text: body,
  primary: link,
  secondary: link,
  rotateMs: z.number().int().min(2000).max(15000).default(3000),
  slides: z.array(z.object({ productId: id, fit, backdrop: hexColour.nullable() })).max(20),
});

const categoryTiles = z.object({ heading, text: body, categoryIds: z.array(id).max(20) });

const productRow = z.object({ heading, productIds: z.array(id).max(50) });

const collectionBanner = z.object({
  sectionHeading: heading,
  heading,
  text: body,
  button: link,
  mediaIds: z.array(id).max(5, "At most 5 images"),
});

const promoRows = z.object({
  rows: z.array(z.object({ title: required(200), text: body, mediaId: id, fit, link })).max(20),
});

const recommendTeaser = z.object({ heading, text: body });

const ICONS = ["layout-grid", "search", "book-open-check", "gift", "package", "message-circle"] as const;

const featurePoints = z.object({
  heading,
  points: z.array(z.object({ icon: z.enum(ICONS), title: required(200), text: body })).max(12),
});

const section = <T extends string, C extends z.ZodType>(type: T, content: C) =>
  z.object({ type: z.literal(type), content });

/** SectionContent of the API contract. Lists may be empty: such a section is not shown publicly. */
export const sectionSchema = z.discriminatedUnion("type", [
  section("hero", hero),
  section("category_tiles", categoryTiles),
  section("product_row", productRow),
  section("collection_banner", collectionBanner),
  section("promo_rows", promoRows),
  section("recommend_teaser", recommendTeaser),
  section("feature_points", featurePoints),
]);

export type SectionContent = z.infer<typeof sectionSchema>;

/** A new section goes last; PUT /order moves it. */
export const createSectionSchema = z.intersection(sectionSchema, z.object({ active: z.boolean().default(true) }));

// content is checked in the service, against the type the section already has.
export const updateSectionSchema = z
  .object({
    type: text.optional(),
    content: z.unknown().optional(),
    active: z.boolean().optional(),
  })
  .refine(({ content, active }) => content !== undefined || active !== undefined, "Send content or active");

export const PAGE_SLUGS = ["about", "contact", "faq", "shipping", "returns", "privacy", "terms"] as const;

export type PageSlug = (typeof PAGE_SLUGS)[number];

// Any text, not the seven: an unknown slug is NOT_FOUND, which the service decides.
export const pageParamsSchema = z.object({ slug: id });

export const pageSchema = z
  .object({
    title: required(200),
    // Markdown, kept as typed.
    body: text.max(100_000),
    active: z.boolean(),
  })
  .superRefine(({ body, active }, ctx) => {
    if (active && !body.trim()) {
      ctx.addIssue({ code: "custom", path: ["body"], message: "Write the page before making it active" });
    }
  });

export type CreateSectionInput = z.infer<typeof createSectionSchema>;
export type UpdateSectionInput = z.infer<typeof updateSectionSchema>;
export type PageInput = z.infer<typeof pageSchema>;
