import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

afterAll(() => prisma.$disconnect());

describe("app", () => {
  it("reports health with database", async () => {
    const res = await request(createApp()).get("/api/v1/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
  });

  it("returns the error shape for unknown routes", async () => {
    const res = await request(createApp()).get("/api/v1/nope");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });

  it("sends security headers", async () => {
    const res = await request(createApp()).get("/api/v1/health");
    expect(res.headers["content-security-policy"]).toBeDefined();
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });

  it("rejects malformed JSON as VALIDATION", async () => {
    const res = await request(createApp()).post("/api/v1/nope").type("json").send("{oops");
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION");
  });

  it("rejects a JSON body over 1 MB as VALIDATION", async () => {
    const res = await request(createApp())
      .post("/api/v1/nope")
      .send({ text: "a".repeat(1024 * 1024) });
    expect(res.status).toBe(400);
    expect(res.body.error).toEqual({ code: "VALIDATION", message: "Request body is too large" });
  });
});
