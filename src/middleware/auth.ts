import type { RequestHandler } from "express";
import { AppError } from "../lib/errors.js";
import { readSessionToken, resumeSession, setSessionCookie } from "../modules/auth/session.js";

/** Sets res.locals.user (AdminIdentity) and res.locals.session (SessionInfo). */
export const requireAdmin: RequestHandler = async (req, res, next) => {
  const token = readSessionToken(req);
  const session = token ? await resumeSession(token) : null;
  if (!token || !session) throw new AppError("UNAUTHENTICATED", "Please log in");

  res.locals.user = session.user;
  res.locals.session = { id: session.id, csrfToken: session.csrfToken };
  setSessionCookie(res, token);
  next();
};
