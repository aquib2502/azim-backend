import express from "express";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import { logger } from "./lib/logger.js";
import { prisma } from "./lib/prisma.js";
import { errorHandler, notFound } from "./middleware/error.js";
import { adminRoutes } from "./modules/admin.js";
import { mediaFiles } from "./modules/media/routes.js";

export function createApp(): express.Express {
  const app = express();

  app.use(pinoHttp({ logger }));
  app.use(helmet());
  app.use("/media", mediaFiles());
  app.use(express.json({ limit: "1mb" }));

  app.get("/api/v1/health", async (_req, res) => {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: "ok" });
  });

  app.use("/api/v1/admin", adminRoutes());

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
