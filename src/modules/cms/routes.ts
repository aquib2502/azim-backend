import { Router, type Response } from "express";
import { idParamsSchema } from "../../lib/strings.js";
import { validate } from "../../middleware/validate.js";
import type { AdminIdentity } from "../auth/session.js";
import { orderSchema } from "../catalog/schema.js";
import { createSectionSchema, pageParamsSchema, pageSchema, updateSectionSchema } from "./schema.js";
import {
  createSection,
  deleteSection,
  listPages,
  listSections,
  orderSections,
  savePage,
  updateSection,
} from "./service.js";

// All mounted behind requireAdmin and requireCsrf.

const actorId = (res: Response) => (res.locals.user as AdminIdentity).id;

export const sectionRoutes = Router();

sectionRoutes.get("/", async (_req, res) => {
  res.json(await listSections());
});

sectionRoutes.post("/", validate({ body: createSectionSchema }), async (_req, res) => {
  res.status(201).json(await createSection(res.locals.input.body, actorId(res)));
});

sectionRoutes.put("/order", validate({ body: orderSchema }), async (_req, res) => {
  await orderSections(res.locals.input.body.ids, actorId(res));
  res.status(204).end();
});

sectionRoutes.patch("/:id", validate({ params: idParamsSchema, body: updateSectionSchema }), async (_req, res) => {
  res.json(await updateSection(res.locals.input.params.id, res.locals.input.body, actorId(res)));
});

sectionRoutes.delete("/:id", validate({ params: idParamsSchema }), async (_req, res) => {
  await deleteSection(res.locals.input.params.id, actorId(res));
  res.status(204).end();
});

export const pageRoutes = Router();

pageRoutes.get("/", async (_req, res) => {
  res.json(await listPages());
});

pageRoutes.put("/:slug", validate({ params: pageParamsSchema, body: pageSchema }), async (_req, res) => {
  res.json(await savePage(res.locals.input.params.slug, res.locals.input.body, actorId(res)));
});
