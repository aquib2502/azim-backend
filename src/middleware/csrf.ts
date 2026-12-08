import { timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";
import { AppError } from "../lib/errors.js";
import type { SessionInfo } from "../modules/auth/session.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function matches(sent: string, expected: string): boolean {
  const a = Buffer.from(sent);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Goes after requireAdmin: a write needs the session's token in the x-csrf-token header. */
export const requireCsrf: RequestHandler = (req, res, next) => {
  if (!SAFE_METHODS.has(req.method)) {
    const session = res.locals.session as SessionInfo | undefined;
    const sent = req.get("x-csrf-token");
    if (!session || !sent || !matches(sent, session.csrfToken)) {
      throw new AppError("CSRF", "Missing or invalid CSRF token");
    }
  }
  next();
};
