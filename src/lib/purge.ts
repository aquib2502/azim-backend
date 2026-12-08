import { logger } from "./logger.js";
import { prisma } from "./prisma.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Deletes expired carts (their lines go with them) and expired admin sessions. */
export async function purgeExpired(): Promise<{ carts: number; sessions: number }> {
  const expired = { where: { expiresAt: { lt: new Date() } } };
  const carts = await prisma.cart.deleteMany(expired);
  const sessions = await prisma.session.deleteMany(expired);
  return { carts: carts.count, sessions: sessions.count };
}

/** Purges now and then daily. The timer never keeps the process alive. Returns what stops it. */
export function startPurgeSchedule(run: () => Promise<unknown> = purgeExpired): () => void {
  const purge = () => {
    // A failed run is only logged: the next one picks up what this one left.
    run().catch((error: unknown) => logger.error({ err: error }, "Purge of expired carts and sessions failed"));
  };
  purge();
  const timer = setInterval(purge, DAY_MS);
  timer.unref();
  return () => clearInterval(timer);
}
