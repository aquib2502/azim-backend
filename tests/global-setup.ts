import { execSync } from "node:child_process";
import { testDatabaseUrl } from "./test-database.js";

/** Brings the test database up to the current migrations before any test file runs. */
export default function setup() {
  execSync("npx prisma migrate deploy", {
    env: { ...process.env, DATABASE_URL: testDatabaseUrl() },
    stdio: "pipe",
  });
}
