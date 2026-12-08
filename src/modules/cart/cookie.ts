import { parseCookie } from "cookie";
import type { Request, Response } from "express";
import { env } from "../../config/env.js";

const COOKIE = "azim_cart";
export const CART_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

export const readCartToken = (req: Request) => parseCookie(req.headers.cookie ?? "")[COOKIE];

export function setCartCookie(res: Response, token: string): void {
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.NODE_ENV === "production",
    path: "/",
    maxAge: CART_LIFETIME_MS,
  });
}
