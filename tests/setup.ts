import { testDatabaseUrl } from "./test-database.js";

process.env.DATABASE_URL = testDatabaseUrl();
process.env.NODE_ENV = "test";
process.env.ALLOWED_ORIGINS = "http://localhost:3000,http://localhost:3001";
