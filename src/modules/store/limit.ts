import type { RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import { env } from "../../config/env.js";
import { AppError } from "../../lib/errors.js";
import { secretEquals } from "../../lib/secrets.js";

/** The store's server renders every visitor's pages from one address, and says who it is with the key. */
function isInternal(sent: string | undefined): boolean {
  const key = env.INTERNAL_API_KEY;
  return key !== undefined && sent !== undefined && secretEquals(sent, key);
}

/** 300 requests per client address per minute. A function, so each app counts on its own. */
export function storeLimiter(): RequestHandler {
  return rateLimit({
    windowMs: 60 * 1000,
    limit: 300,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    skip: (req) => isInternal(req.get("x-internal-key")),
    handler: (_req, _res, next) => {
      next(new AppError("RATE_LIMITED", "Too many requests. Try again in a minute"));
    },
  });
}
