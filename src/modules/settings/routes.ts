import { Router } from "express";
import { validate } from "../../middleware/validate.js";
import type { AdminIdentity } from "../auth/session.js";
import { settingsSchema } from "./schema.js";
import { getSettings, saveSettings } from "./service.js";

// Mounted behind requireAdmin and requireCsrf.
export const settingsRoutes = Router();

settingsRoutes.get("/", async (_req, res) => {
  res.json(await getSettings());
});

settingsRoutes.put("/", validate({ body: settingsSchema }), async (_req, res) => {
  res.json(await saveSettings(res.locals.input.body, (res.locals.user as AdminIdentity).id));
});
