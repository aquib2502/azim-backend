import { Router } from "express";
import { requireAdmin } from "../middleware/auth.js";
import { requireCsrf } from "../middleware/csrf.js";
import { analyticsRoutes } from "./analytics/routes.js";
import { loginRoutes, sessionRoutes } from "./auth/routes.js";
import { categoryRoutes, colourRoutes, productRoutes } from "./catalog/routes.js";
import { pageRoutes, sectionRoutes } from "./cms/routes.js";
import { inventoryRoutes, ledgerExportRoutes, ledgerRoutes, trackingRoutes } from "./inventory/routes.js";
import { mediaRoutes } from "./media/routes.js";
import { settingsRoutes } from "./settings/routes.js";
import { userRoutes } from "./users/routes.js";

/** Everything under /api/v1/admin. Add new routes below the guard, never above it. */
export function adminRoutes(): Router {
  const router = Router();
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  router.use("/auth", loginRoutes());

  router.use(requireAdmin, requireCsrf);
  router.use("/auth", sessionRoutes);
  router.use("/users", userRoutes);
  router.use("/categories", categoryRoutes);
  router.use("/colours", colourRoutes);
  router.use("/products", productRoutes);
  router.use("/products", trackingRoutes);
  router.use("/inventory", inventoryRoutes);
  router.use("/ledger", ledgerRoutes);
  router.use(ledgerExportRoutes);
  router.use(analyticsRoutes);
  router.use("/media", mediaRoutes);
  router.use("/sections", sectionRoutes);
  router.use("/pages", pageRoutes);
  router.use("/settings", settingsRoutes);
  return router;
}
