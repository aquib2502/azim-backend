import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { AppError } from "../../lib/errors.js";
import { validate } from "../../middleware/validate.js";
import { changePasswordSchema, loginSchema } from "./schema.js";
import { changePassword, login, logout } from "./service.js";
import { clearSessionCookie, setSessionCookie, type AdminIdentity, type SessionInfo } from "./session.js";

/**
 * The only admin route that needs no session. A function, so each app counts failures on its own.
 * Ten failed logins per client address in 15 minutes; successful ones are not counted.
 */
export function loginRoutes(): Router {
  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    skipSuccessfulRequests: true,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_req, _res, next) => {
      next(new AppError("RATE_LIMITED", "Too many failed logins. Try again in 15 minutes"));
    },
  });

  const router = Router();
  router.post("/login", limiter, validate({ body: loginSchema }), async (_req, res) => {
    const { token, csrfToken, user } = await login(res.locals.input.body);
    setSessionCookie(res, token);
    res.json({ user, csrfToken });
  });
  return router;
}

/** Mounted behind requireAdmin and requireCsrf. */
export const sessionRoutes = Router();

sessionRoutes.get("/me", (_req, res) => {
  const user = res.locals.user as AdminIdentity;
  const { csrfToken } = res.locals.session as SessionInfo;
  res.json({ user, csrfToken });
});

sessionRoutes.post("/logout", async (_req, res) => {
  const user = res.locals.user as AdminIdentity;
  const session = res.locals.session as SessionInfo;
  await logout(session.id, user.id);
  clearSessionCookie(res);
  res.status(204).end();
});

sessionRoutes.post("/password", validate({ body: changePasswordSchema }), async (_req, res) => {
  const user = res.locals.user as AdminIdentity;
  const session = res.locals.session as SessionInfo;
  await changePassword(user.id, session.id, res.locals.input.body);
  res.status(204).end();
});
