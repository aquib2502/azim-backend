import { config } from "dotenv";

/** The database the tests may wipe. Refuses anything whose name does not end in _test. */
export function testDatabaseUrl(): string {
  config({ quiet: true });
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !new URL(url).pathname.endsWith("_test")) {
    throw new Error("TEST_DATABASE_URL must be set to a database whose name ends in _test (see .env.example)");
  }
  return url;
}
