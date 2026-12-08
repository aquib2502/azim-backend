/** Imports the old storefront's content: npm run seed. Safe to run again. */
import { runSeed } from "../prisma/seed/index.js";
import { prisma } from "../src/lib/prisma.js";

try {
  await runSeed();
} finally {
  await prisma.$disconnect();
}
