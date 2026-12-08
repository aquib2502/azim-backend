import express from "express";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import { env } from "./config/env.js";
import { logger } from "./lib/logger.js";
import { prisma } from "./lib/prisma.js";
import { errorHandler, notFound } from "./middleware/error.js";
import { adminRoutes } from "./modules/admin.js";
import { mediaFiles } from "./modules/media/routes.js";
import { storeLimiter } from "./modules/store/limit.js";
import { storeRoutes } from "./modules/store/routes.js";

export function createApp(): express.Express {
  const app = express();
  // So req.ip is the visitor behind the store's proxy, which the rate limits count by.
  app.set("trust proxy", env.TRUST_PROXY);

  app.use(pinoHttp({ logger }));
  app.use(helmet());
  app.use("/media", mediaFiles());
  // Before the body is read, so a refused request costs as little as possible.
  app.use("/api/v1/store", storeLimiter());
  app.use(express.json({ limit: "1mb" }));

  app.get("/api/v1/health", async (_req, res) => {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: "ok" });
  });

  app.use("/api/v1/store", storeRoutes);
  app.use("/api/v1/admin", adminRoutes());

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
