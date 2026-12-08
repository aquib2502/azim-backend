import { Router } from "express";
import { requireOrigin } from "../../middleware/origin.js";
import { validate } from "../../middleware/validate.js";
import { readCartToken, setCartCookie } from "./cookie.js";
import { lineParamsSchema, lineSchema } from "./schema.js";
import { getCart, setCartLine } from "./service.js";

export const cartRoutes = Router();

// One visitor's own: no cache may keep it.
cartRoutes.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

cartRoutes.get("/", async (req, res) => {
  res.json(await getCart(readCartToken(req)));
});

cartRoutes.put(
  "/lines/:variantId",
  requireOrigin,
  validate({ params: lineParamsSchema, body: lineSchema }),
  async (req, res) => {
    const { params, body } = res.locals.input;
    const { cart, token } = await setCartLine(readCartToken(req), params.variantId, body.quantity);
    if (token) setCartCookie(res, token);
    res.json(cart);
  },
);
