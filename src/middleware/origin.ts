import type { RequestHandler } from "express";
import { env } from "../config/env.js";
import { AppError } from "../lib/errors.js";

/**
 * The CSRF guard for writes that need no login: a browser names the page's origin on every such
 * request and a page cannot forge it, so only our own sites get through.
 */
export const requireOrigin: RequestHandler = (req, _res, next) => {
  const origin = req.get("origin");
  if (!origin || !env.ALLOWED_ORIGINS.includes(origin)) {
    throw new AppError("CSRF", "This request did not come from the store");
  }
  next();
};
