import { Router, type Response } from "express";
import { idParamsSchema } from "../../lib/strings.js";
import { validate } from "../../middleware/validate.js";
import type { AdminIdentity } from "../auth/session.js";
import {
  createCategorySchema,
  createColourSchema,
  orderSchema,
  productActiveSchema,
  productQuerySchema,
  productSchema,
  productUpdateSchema,
  updateCategorySchema,
  updateColourSchema,
} from "./schema.js";
import {
  createCategory,
  createColour,
  createProduct,
  deleteCategory,
  deleteColour,
  deleteProduct,
  getProduct,
  listCategories,
  listColours,
  listProducts,
  orderCategories,
  setProductActive,
  updateCategory,
  updateColour,
  updateProduct,
} from "./service.js";

// All mounted behind requireAdmin and requireCsrf.

const actorId = (res: Response) => (res.locals.user as AdminIdentity).id;

export const categoryRoutes = Router();

categoryRoutes.get("/", async (_req, res) => {
  res.json(await listCategories());
});

categoryRoutes.post("/", validate({ body: createCategorySchema }), async (_req, res) => {
  res.status(201).json(await createCategory(res.locals.input.body, actorId(res)));
});

categoryRoutes.put("/order", validate({ body: orderSchema }), async (_req, res) => {
  await orderCategories(res.locals.input.body.ids, actorId(res));
  res.status(204).end();
});

categoryRoutes.patch("/:id", validate({ params: idParamsSchema, body: updateCategorySchema }), async (_req, res) => {
  res.json(await updateCategory(res.locals.input.params.id, res.locals.input.body, actorId(res)));
});

categoryRoutes.delete("/:id", validate({ params: idParamsSchema }), async (_req, res) => {
  await deleteCategory(res.locals.input.params.id, actorId(res));
  res.status(204).end();
});

export const colourRoutes = Router();

colourRoutes.get("/", async (_req, res) => {
  res.json(await listColours());
});

colourRoutes.post("/", validate({ body: createColourSchema }), async (_req, res) => {
  res.status(201).json(await createColour(res.locals.input.body, actorId(res)));
});

colourRoutes.patch("/:id", validate({ params: idParamsSchema, body: updateColourSchema }), async (_req, res) => {
  res.json(await updateColour(res.locals.input.params.id, res.locals.input.body, actorId(res)));
});

colourRoutes.delete("/:id", validate({ params: idParamsSchema }), async (_req, res) => {
  await deleteColour(res.locals.input.params.id, actorId(res));
  res.status(204).end();
});

export const productRoutes = Router();

productRoutes.get("/", validate({ query: productQuerySchema }), async (_req, res) => {
  res.json(await listProducts(res.locals.input.query));
});

productRoutes.post("/", validate({ body: productSchema }), async (_req, res) => {
  res.status(201).json(await createProduct(res.locals.input.body, actorId(res)));
});

productRoutes.get("/:id", validate({ params: idParamsSchema }), async (_req, res) => {
  res.json(await getProduct(res.locals.input.params.id));
});

productRoutes.patch("/:id", validate({ params: idParamsSchema, body: productUpdateSchema }), async (_req, res) => {
  res.json(await updateProduct(res.locals.input.params.id, res.locals.input.body, actorId(res)));
});

productRoutes.patch(
  "/:id/active",
  validate({ params: idParamsSchema, body: productActiveSchema }),
  async (_req, res) => {
    res.json(await setProductActive(res.locals.input.params.id, res.locals.input.body.active, actorId(res)));
  },
);

productRoutes.delete("/:id", validate({ params: idParamsSchema }), async (_req, res) => {
  await deleteProduct(res.locals.input.params.id, actorId(res));
  res.status(204).end();
});
