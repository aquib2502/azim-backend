import { Router } from "express";
import { validate } from "../../middleware/validate.js";
import { analyticsQuerySchema } from "./schema.js";
import { getAnalytics, getDashboard } from "./service.js";

// Mounted behind requireAdmin.

export const analyticsRoutes = Router();

analyticsRoutes.get("/dashboard", async (_req, res) => {
  res.json(await getDashboard());
});

analyticsRoutes.get("/analytics", validate({ query: analyticsQuerySchema }), async (_req, res) => {
  const { from, to } = res.locals.input.query;
  res.json(await getAnalytics(from, to));
});
