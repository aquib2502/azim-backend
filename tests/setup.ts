import { config } from "dotenv";

config({ quiet: true });

const url = process.env.TEST_DATABASE_URL;
if (!url || !new URL(url).pathname.endsWith("_test")) {
  throw new Error("TEST_DATABASE_URL must be set to a database whose name ends in _test (see .env.example)");
}

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = url;
process.env.ALLOWED_ORIGINS = "http://localhost:3000,http://localhost:3001";
