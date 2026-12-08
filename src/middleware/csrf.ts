import type { RequestHandler } from "express";
import { AppError } from "../lib/errors.js";
import { secretEquals } from "../lib/secrets.js";
import type { SessionInfo } from "../modules/auth/session.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Goes after requireAdmin: a write needs the session's token in the x-csrf-token header. */
export const requireCsrf: RequestHandler = (req, res, next) => {
  if (!SAFE_METHODS.has(req.method)) {
    const session = res.locals.session as SessionInfo | undefined;
    const sent = req.get("x-csrf-token");
    if (!session || !sent || !secretEquals(sent, session.csrfToken)) {
      throw new AppError("CSRF", "Missing or invalid CSRF token");
    }
  }
  next();
};
