import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";
import { testDatabaseUrl } from "./test-database.js";

process.env.DATABASE_URL = testDatabaseUrl();
process.env.NODE_ENV = "test";
process.env.ALLOWED_ORIGINS = "http://localhost:3000,http://localhost:3001";
// A new folder for every test file, so no test writes to the developer's uploads.
const uploadDir = join(tmpdir(), `azim-test-uploads-${randomUUID()}`);
process.env.UPLOAD_DIR = uploadDir;
afterAll(() => rm(uploadDir, { recursive: true, force: true }));
