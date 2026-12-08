import { Router } from "express";
import { idParamsSchema } from "../../lib/strings.js";
import { validate } from "../../middleware/validate.js";
import type { AdminIdentity } from "../auth/session.js";
import { createUserSchema } from "./schema.js";
import { createUser, deleteUser, listUsers } from "./service.js";

/** Mounted behind requireAdmin and requireCsrf. */
export const userRoutes = Router();

userRoutes.get("/", async (_req, res) => {
  res.json(await listUsers());
});

userRoutes.post("/", validate({ body: createUserSchema }), async (_req, res) => {
  const actor = res.locals.user as AdminIdentity;
  res.status(201).json(await createUser(res.locals.input.body, actor.id));
});

userRoutes.delete("/:id", validate({ params: idParamsSchema }), async (_req, res) => {
  const actor = res.locals.user as AdminIdentity;
  await deleteUser(res.locals.input.params.id, actor.id);
  res.status(204).end();
});
