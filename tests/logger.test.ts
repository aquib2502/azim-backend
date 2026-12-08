import express from "express";
import { pinoHttp } from "pino-http";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createLogger } from "../src/lib/logger.js";

describe("request logging", () => {
  it("redacts cookies, the CSRF token and the internal key", async () => {
    let output = "";
    const logger = createLogger("info", { write: (line) => void (output += line) });
    const app = express();
    app.use(pinoHttp({ logger }));
    app.get("/", (_req, res) => {
      res.cookie("azim_admin", "response-secret").end();
    });

    await request(app)
      .get("/")
      .set("Cookie", "azim_admin=request-secret").set("x-csrf-token", "csrf-secret")
      .set("x-internal-key", "internal-secret");

    expect(output).toContain("[Redacted]");
    expect(output).not.toMatch(/request-secret|response-secret|csrf-secret|internal-secret/);
  });
});
