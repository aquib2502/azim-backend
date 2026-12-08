import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError } from "zod";
import { Prisma } from "../generated/prisma/client.js";
import { AppError } from "../lib/errors.js";

export const notFound: RequestHandler = () => {
  throw new AppError("NOT_FOUND", "Not found");
};

function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;

  if (error instanceof ZodError) {
    const fields = Object.fromEntries(error.issues.map((issue) => [issue.path.join("."), issue.message]));
    return new AppError("VALIDATION", "Invalid input", fields);
  }

  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    return new AppError("CONFLICT", "A record with these values already exists");
  }

  // Express and its body parser mark the client's mistakes with a 4xx status.
  const { status, type } = (error ?? {}) as { status?: unknown; type?: unknown };
  if (typeof status === "number" && status >= 400 && status < 500) {
    const message = type === "entity.too.large" ? "Request body is too large" : "Malformed request";
    return new AppError("VALIDATION", message);
  }

  return new AppError("INTERNAL", "Something went wrong");
}

export const errorHandler: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  const { status, code, message, fields } = toAppError(error);
  // pino-http logs res.err with the request; the client never sees it.
  if (code === "INTERNAL") res.err = error as Error;
  res.status(status).json({ error: { code, message, fields } });
};
