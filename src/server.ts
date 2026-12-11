import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { listen } from "./lib/listen.js";
import { logger } from "./lib/logger.js";
import { prisma } from "./lib/prisma.js";
import { startPurgeSchedule } from "./lib/purge.js";

const server = listen(createApp(), env.PORT, (error) => {
  if (error) throw error;
  logger.info(`API listening on port ${env.PORT}`);
});

const stopPurge = startPurgeSchedule();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    stopPurge();
    server.close(() => void prisma.$disconnect());
  });
}
