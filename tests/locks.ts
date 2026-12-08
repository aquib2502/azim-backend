import { prisma } from "../src/lib/prisma.js";

/** Waits until this many connections to the test database are waiting for a lock. */
export async function waitForBlocked(count: number): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const [row] = await prisma.$queryRaw<{ waiting: number }[]>`
      SELECT count(*)::int AS waiting FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (row!.waiting >= count) return;
    await new Promise((done) => setTimeout(done, 10));
  }
  throw new Error(`Expected ${count} blocked connections`);
}

const outcome = <T>(promise: Promise<T>) => Promise.allSettled([promise]).then(([result]) => result);

/**
 * Runs two writes that overlap for certain. The first is stopped just before it commits, at its
 * audit row; the second then starts and has to wait for it.
 */
export async function overlap<A, B>(first: () => Promise<A>, second: () => Promise<B>) {
  let release!: () => void;
  let locked!: () => void;
  const gate = new Promise<void>((done) => (release = done));
  const ready = new Promise<void>((done) => (locked = done));
  const blocker = prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`LOCK TABLE "AuditLog" IN SHARE MODE`;
      locked();
      await gate;
    },
    { timeout: 15_000 },
  );
  await ready;
  try {
    const a = outcome(first());
    await waitForBlocked(1);
    const b = outcome(second());
    await waitForBlocked(2);
    release();
    return [await a, await b] as const;
  } finally {
    release();
    await blocker;
  }
}
