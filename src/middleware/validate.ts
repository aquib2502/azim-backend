import type { RequestHandler } from "express";
import type { ZodType } from "zod";

export type ZodSchemas = { body?: ZodType; query?: ZodType; params?: ZodType };

/** Parsed values go on res.locals.input; a ZodError reaches the error handler. */
export function validate(schemas: ZodSchemas): RequestHandler {
  return (req, res, next) => {
    const input: Partial<Record<keyof ZodSchemas, unknown>> = {};
    for (const part of ["params", "query", "body"] as const) {
      const schema = schemas[part];
      if (schema) input[part] = schema.parse(req[part]);
    }
    res.locals.input = input;
    next();
  };
}
