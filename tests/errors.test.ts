import express, { type RequestHandler } from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Prisma } from "../src/generated/prisma/client.js";
import { AppError } from "../src/lib/errors.js";
import { errorHandler } from "../src/middleware/error.js";
import { validate } from "../src/middleware/validate.js";

function appWith(...handlers: RequestHandler[]) {
  const app = express();
  app.use(express.json());
  app.post("/t/:id", ...handlers);
  app.use(errorHandler);
  return app;
}

const throwing = (error: unknown) =>
  appWith(async () => {
    throw error;
  });

describe("error handler", () => {
  it("uses the code, status, message and fields of an AppError", async () => {
    const res = await request(throwing(new AppError("IN_USE", "Category has products", { id: "used" }))).post("/t/1");
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: { code: "IN_USE", message: "Category has products", fields: { id: "used" } } });
  });

  it("maps a Prisma unique violation to CONFLICT", async () => {
    const error = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
      code: "P2002",
      clientVersion: Prisma.prismaVersion.client,
    });
    const res = await request(throwing(error)).post("/t/1");
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("CONFLICT");
  });

  it("tells caches to keep no error", async () => {
    const app = appWith((_req, res, next) => {
      res.set("Cache-Control", "public, max-age=31536000, immutable");
      next(new AppError("NOT_FOUND", "Gone"));
    });

    const res = await request(app).post("/t/1");

    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("hides the internals of unknown errors", async () => {
    const res = await request(throwing(new Error("password is hunter2"))).post("/t/1");
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: { code: "INTERNAL", message: "Something went wrong" } });
  });
});

describe("validate", () => {
  const schemas = {
    body: z.object({ variants: z.array(z.object({ price: z.number().int() })) }),
    query: z.object({ page: z.coerce.number().default(1) }),
    params: z.object({ id: z.coerce.number() }),
  };
  const echo = appWith(validate(schemas), (_req, res) => {
    res.json(res.locals.input);
  });

  it("puts the parsed values on res.locals.input", async () => {
    const res = await request(echo)
      .post("/t/7?page=2")
      .send({ variants: [{ price: 5 }], extra: true });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ body: { variants: [{ price: 5 }] }, query: { page: 2 }, params: { id: 7 } });
  });

  it("answers VALIDATION with a field for each dotted path", async () => {
    const res = await request(echo)
      .post("/t/7")
      .send({ variants: [{ price: 1.5 }] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION");
    expect(Object.keys(res.body.error.fields)).toEqual(["variants.0.price"]);
  });
});
