import { createHash, randomBytes } from "node:crypto";
import { parseCookie } from "cookie";
import type { CookieOptions, Request, Response } from "express";
import { env } from "../../config/env.js";
import { prisma } from "../../lib/prisma.js";

const COOKIE = "azim_admin";
const LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

export type AdminIdentity = { id: string; email: string };
/** What requireAdmin leaves on res.locals, beside `user`. */
export type SessionInfo = { id: string; csrfToken: string };

export const newToken = () => randomBytes(32).toString("base64url");
/** Only this hash is stored: a leaked database holds no usable session. */
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
export const expiryFromNow = () => new Date(Date.now() + LIFETIME_MS);

const cookieOptions = (): CookieOptions => ({
  httpOnly: true,
  sameSite: "lax",
  secure: env.NODE_ENV === "production",
  path: "/",
});

export const readSessionToken = (req: Request) => parseCookie(req.headers.cookie ?? "")[COOKIE];

export function setSessionCookie(res: Response, token: string): void {
  res.cookie(COOKIE, token, { ...cookieOptions(), maxAge: LIFETIME_MS });
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(COOKIE, cookieOptions());
}

/** The live session for a token, with its expiry pushed 7 days ahead; null if unknown or expired. */
export async function resumeSession(token: string) {
  const session = await prisma.session.findUnique({
    where: { tokenHash: hashToken(token) },
    select: { id: true, csrfToken: true, user: { select: { id: true, email: true } } },
  });
  if (!session) return null;

  // Conditional, so an expired or just-ended session is never brought back.
  const { count } = await prisma.session.updateMany({
    where: { id: session.id, expiresAt: { gt: new Date() } },
    data: { expiresAt: expiryFromNow() },
  });
  return count === 1 ? session : null;
}
