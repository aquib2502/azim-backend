import { config } from "dotenv";
import { defineConfig } from "prisma/config";

config({ quiet: true });

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  // Not env("DATABASE_URL"): that would make `prisma generate` fail on a fresh install with no .env.
  datasource: { url: process.env.DATABASE_URL },
});
