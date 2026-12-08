import { createHash } from "node:crypto";
import argon2 from "argon2";
import { parseSetCookie } from "cookie";
import request, { type Response } from "supertest";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { prisma } from "../src/lib/prisma.js";
import { adminAgent, createAdmin, PASSWORD, resetDb } from "./helpers.js";

const LOGIN = "/api/v1/admin/auth/login";
const LOGOUT = "/api/v1/admin/auth/logout";
const ME = "/api/v1/admin/auth/me";
const CHANGE = "/api/v1/admin/auth/password";
const USERS = "/api/v1/admin/users";

const EMAIL = "owner@example.com";
const SEVEN_DAYS = 7 * 24 * 60 * 60 * 1000;

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

const cookies = (res: Response) => res.headers["set-cookie"] as unknown as string[];
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** Logs in and returns the raw cookie and CSRF token, for requests built by hand. */
async function logIn(app = createApp(), email = EMAIL, password = PASSWORD) {
  const res = await request(app).post(LOGIN).send({ email, password });
  expect(res.status).toBe(200);
  const { value } = parseSetCookie(cookies(res)[0]!);
  return { app, res, token: value!, cookie: `azim_admin=${value}`, csrfToken: res.body.csrfToken as string };
}

const auditRows = () =>
  prisma.auditLog.findMany({
    select: { userId: true, action: true, entity: true, entityId: true },
    orderBy: { createdAt: "asc" },
  });

describe("login", () => {
  it("sets an HttpOnly session cookie and returns the user and CSRF token", async () => {
    const user = await createAdmin(EMAIL);
    const { res } = await logIn();

    expect(cookies(res)[0]).toMatch(/azim_admin=.+HttpOnly.+SameSite=Lax/i);
    expect(parseSetCookie(cookies(res)[0]!)).toMatchObject({ path: "/", maxAge: SEVEN_DAYS / 1000 });
    expect(cookies(res)[0]).not.toMatch(/Secure/i);
    expect(res.body.csrfToken).toBeTypeOf("string");
    expect(res.body).toEqual({ user: { id: user.id, email: EMAIL }, csrfToken: res.body.csrfToken });
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("marks the cookie Secure in production", async () => {
    await createAdmin(EMAIL);
    const previous = env.NODE_ENV;
    env.NODE_ENV = "production";
    try {
      const { res } = await logIn();
      expect(cookies(res)[0]).toMatch(/; Secure/i);
    } finally {
      env.NODE_ENV = previous;
    }
  });

  it("stores only a SHA-256 of a 32 byte token, and an argon2id password hash", async () => {
    await createAdmin(EMAIL);
    const { token } = await logIn();

    expect(Buffer.from(token, "base64url")).toHaveLength(32);
    const [session] = await prisma.session.findMany();
    expect(session!.tokenHash).toBe(sha256(token));
    expect(JSON.stringify(session)).not.toContain(token);
  });

  it("ignores the case of the email and spaces around it", async () => {
    await createAdmin(EMAIL);
    await logIn(createApp(), "  Owner@Example.COM ");
  });

  it("gives the same answer for a wrong password and an unknown email", async () => {
    await createAdmin(EMAIL);
    const app = createApp();
    const wrongPw = await request(app).post(LOGIN).send({ email: EMAIL, password: "not the password" });
    const unknownEmail = await request(app).post(LOGIN).send({ email: "who@example.com", password: PASSWORD });

    expect(wrongPw.body).toEqual(unknownEmail.body);
    expect(wrongPw.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPw.body.error.code).toBe("UNAUTHENTICATED");
    expect(wrongPw.headers["set-cookie"]).toBeUndefined();
    expect(unknownEmail.headers["set-cookie"]).toBeUndefined();
  });

  it("does the same password verification work for an unknown email", async () => {
    const user = await createAdmin(EMAIL);
    const verify = vi.spyOn(argon2, "verify");
    try {
      await request(createApp()).post(LOGIN).send({ email: "who@example.com", password: PASSWORD });
      expect(verify).toHaveBeenCalledTimes(1);
      // Same algorithm and cost parameters as a real account's hash.
      const parameters = (hash: string) => hash.split("$").slice(1, 4).join("$");
      expect(parameters(verify.mock.calls[0]![0])).toBe(parameters(user.passwordHash));
      expect(parameters(user.passwordHash)).toMatch(/^argon2id\$/);
    } finally {
      verify.mockRestore();
    }
  });

  it("answers VALIDATION without a password", async () => {
    const res = await request(createApp()).post(LOGIN).send({ email: EMAIL });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION");
  });

  it("records the login in the audit log", async () => {
    const user = await createAdmin(EMAIL);
    await logIn();
    const session = await prisma.session.findFirstOrThrow();
    expect(await auditRows()).toEqual([
      { userId: user.id, action: "login", entity: "Session", entityId: session.id },
    ]);
  });
});

describe("login rate limit", () => {
  const fail = (app: ReturnType<typeof createApp>) =>
    request(app).post(LOGIN).send({ email: EMAIL, password: "not the password" });

  it("answers RATE_LIMITED to the 11th failed login within 15 minutes, even with the right password", async () => {
    await createAdmin(EMAIL);
    const app = createApp();
    for (let attempt = 1; attempt <= 10; attempt++) expect((await fail(app)).status).toBe(401);

    const eleventh = await fail(app);
    expect(eleventh.status).toBe(429);
    expect(eleventh.body.error.code).toBe("RATE_LIMITED");

    const right = await request(app).post(LOGIN).send({ email: EMAIL, password: PASSWORD });
    expect(right.status).toBe(429);
    expect(right.headers["set-cookie"]).toBeUndefined();

    // Each app has its own counter.
    expect((await fail(createApp())).status).toBe(401);
  });

  it("does not count successful logins", async () => {
    await createAdmin(EMAIL);
    const app = createApp();
    for (let attempt = 1; attempt <= 11; attempt++) await logIn(app);
    expect((await fail(app)).status).toBe(401);
  });
});

describe("sessions", () => {
  it("returns the user and CSRF token from /me", async () => {
    const user = await createAdmin(EMAIL);
    const { app, cookie, csrfToken } = await logIn();
    const res = await request(app).get(ME).set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ user: { id: user.id, email: EMAIL }, csrfToken });
  });

  it.each([
    ["get", ME],
    ["post", LOGOUT],
    ["post", CHANGE],
    ["get", USERS],
    ["post", USERS],
    ["delete", `${USERS}/anything`],
  ] as const)("refuses %s %s without a cookie", async (method, url) => {
    const res = await request(createApp())[method](url);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHENTICATED");
  });

  it("refuses an unknown token, including the stored hash itself", async () => {
    await createAdmin(EMAIL);
    const { app, token } = await logIn();
    for (const value of ["nonsense", sha256(token), ""]) {
      const res = await request(app).get(ME).set("Cookie", `azim_admin=${value}`);
      expect(res.status).toBe(401);
    }
  });

  it("refuses an expired session and does not revive it", async () => {
    await createAdmin(EMAIL);
    const { app, cookie } = await logIn();
    const past = new Date(Date.now() - 1000);
    await prisma.session.updateMany({ data: { expiresAt: past } });

    expect((await request(app).get(ME).set("Cookie", cookie)).status).toBe(401);
    expect((await prisma.session.findFirstOrThrow()).expiresAt).toEqual(past);
  });

  it("slides the 7 day expiry, in the database and the cookie, on each use", async () => {
    await createAdmin(EMAIL);
    const { app, cookie, token } = await logIn();
    await prisma.session.updateMany({ data: { expiresAt: new Date(Date.now() + 60_000) } });

    const before = Date.now();
    const res = await request(app).get(ME).set("Cookie", cookie);

    const { expiresAt } = await prisma.session.findFirstOrThrow();
    expect(expiresAt.getTime()).toBeGreaterThanOrEqual(before + SEVEN_DAYS);
    expect(expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + SEVEN_DAYS);
    expect(parseSetCookie(cookies(res)[0]!)).toMatchObject({
      name: "azim_admin",
      value: token,
      maxAge: SEVEN_DAYS / 1000,
      httpOnly: true,
    });
  });
});

describe("CSRF", () => {
  it("refuses a POST without the x-csrf-token header", async () => {
    await createAdmin(EMAIL);
    const { app, cookie } = await logIn();
    const res = await request(app).post(LOGOUT).set("Cookie", cookie);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("CSRF");
    expect(await prisma.session.count()).toBe(1);
  });

  it("refuses a wrong token, and another session's token", async () => {
    await createAdmin(EMAIL);
    const first = await logIn();
    const second = await logIn(first.app);
    expect(second.csrfToken).not.toBe(first.csrfToken);

    for (const token of ["nonsense", second.csrfToken]) {
      const res = await request(first.app).post(LOGOUT).set("Cookie", first.cookie).set("x-csrf-token", token);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("CSRF");
    }
  });

  it("is checked on DELETE as well, before anything changes", async () => {
    await createAdmin(EMAIL);
    const other = await createAdmin("other@example.com");
    const { app, cookie } = await logIn();
    const res = await request(app).delete(`${USERS}/${other.id}`).set("Cookie", cookie);
    expect(res.status).toBe(403);
    expect(await prisma.adminUser.count()).toBe(2);
  });
});

describe("logout", () => {
  it("ends the session and clears the cookie", async () => {
    const user = await createAdmin(EMAIL);
    const { app, cookie, csrfToken } = await logIn();
    const session = await prisma.session.findFirstOrThrow();

    const res = await request(app).post(LOGOUT).set("Cookie", cookie).set("x-csrf-token", csrfToken);
    expect(res.status).toBe(204);
    // The browser keeps the last Set-Cookie for a name.
    const last = parseSetCookie(cookies(res).at(-1)!);
    expect(last).toMatchObject({ name: "azim_admin", value: "" });
    expect(last.expires!.getTime()).toBeLessThan(Date.now());

    expect((await request(app).get(ME).set("Cookie", cookie)).status).toBe(401);
    expect(await prisma.session.count()).toBe(0);
    expect(await auditRows()).toContainEqual({
      userId: user.id,
      action: "logout",
      entity: "Session",
      entityId: session.id,
    });
  });
});

describe("changing the password", () => {
  const NEW_PASSWORD = "a brand new passphrase";
  const change = (session: Awaited<ReturnType<typeof logIn>>, body: object) =>
    request(session.app).post(CHANGE).set("Cookie", session.cookie).set("x-csrf-token", session.csrfToken).send(body);

  it("ends the user's other sessions, keeps this one and nobody else's is touched", async () => {
    const user = await createAdmin(EMAIL);
    await createAdmin("other@example.com");
    const here = await logIn();
    const elsewhere = await logIn(here.app);
    const stranger = await logIn(here.app, "other@example.com");

    const res = await change(here, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
    expect(res.status).toBe(204);

    const me = (cookie: string) => request(here.app).get(ME).set("Cookie", cookie);
    expect((await me(here.cookie)).status).toBe(200);
    expect((await me(elsewhere.cookie)).status).toBe(401);
    expect((await me(stranger.cookie)).status).toBe(200);

    const oldLogin = await request(here.app).post(LOGIN).send({ email: EMAIL, password: PASSWORD });
    expect(oldLogin.status).toBe(401);
    await logIn(here.app, EMAIL, NEW_PASSWORD);
    expect(await auditRows()).toContainEqual({
      userId: user.id,
      action: "password",
      entity: "AdminUser",
      entityId: user.id,
    });
  });

  it("rejects a wrong current password as VALIDATION and changes nothing", async () => {
    const user = await createAdmin(EMAIL);
    const here = await logIn();
    await logIn(here.app);

    const res = await change(here, { currentPassword: "not the password", newPassword: NEW_PASSWORD });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION");
    expect(res.body.error.fields).toHaveProperty("currentPassword");
    expect(await prisma.session.count()).toBe(2);
    expect((await prisma.adminUser.findUniqueOrThrow({ where: { id: user.id } })).passwordHash).toBe(
      user.passwordHash,
    );
  });

  it("requires 12 characters for the new password", async () => {
    await createAdmin(EMAIL);
    const here = await logIn();
    const res = await change(here, { currentPassword: PASSWORD, newPassword: "elevenchars" });
    expect(res.status).toBe(400);
    expect(res.body.error.fields).toHaveProperty("newPassword");
  });

  it("does not leave a session behind for a login that checked the old password", async () => {
    await createAdmin(EMAIL);
    const here = await logIn();
    const verify = argon2.verify;
    let changed: Response | undefined;
    // The password changes after the second login has verified the old one, before it creates its session.
    const spy = vi.spyOn(argon2, "verify").mockImplementationOnce(async (hash, password) => {
      const matches = await verify(hash, password);
      changed = await change(here, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
      return matches;
    });
    try {
      const late = await request(here.app).post(LOGIN).send({ email: EMAIL, password: PASSWORD });
      expect(changed!.status).toBe(204);
      expect(late.status).toBe(401);
      expect(await prisma.session.count()).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("admin users", () => {
  it("lists accounts without password hashes", async () => {
    const admin = await adminAgent();
    const res = await admin.get(USERS);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([{ id: admin.userId, email: expect.any(String) }]);
  });

  it("creates an account that can log in, and records who created it", async () => {
    const admin = await adminAgent();
    const res = await admin.post(USERS).send({ email: "New@Example.com", password: PASSWORD });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ id: expect.any(String), email: "new@example.com" });

    const stored = await prisma.adminUser.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(stored.passwordHash).toMatch(/^\$argon2id\$/);
    await logIn(createApp(), "new@example.com");
    expect(await auditRows()).toContainEqual({
      userId: admin.userId,
      action: "create",
      entity: "AdminUser",
      entityId: res.body.id,
    });
  });

  it("answers CONFLICT for a duplicate email (a real unique violation)", async () => {
    const admin = await adminAgent();
    await createAdmin(EMAIL);
    const res = await admin.post(USERS).send({ email: "OWNER@example.com", password: PASSWORD });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("CONFLICT");
    expect(await prisma.adminUser.count()).toBe(2);
    expect(await prisma.auditLog.count({ where: { action: "create" } })).toBe(0);
  });

  it("rejects a bad email or a short password", async () => {
    const admin = await adminAgent();
    const res = await admin.post(USERS).send({ email: "nope", password: "short" });
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.error.fields).sort()).toEqual(["email", "password"]);
  });

  it("deletes another account and ends its sessions", async () => {
    const admin = await adminAgent();
    const other = await createAdmin(EMAIL);
    const theirs = await logIn();

    expect((await admin.delete(`${USERS}/${other.id}`)).status).toBe(204);
    expect((await request(theirs.app).get(ME).set("Cookie", theirs.cookie)).status).toBe(401);
    expect(await prisma.adminUser.count()).toBe(1);
    expect(await auditRows()).toContainEqual({
      userId: admin.userId,
      action: "delete",
      entity: "AdminUser",
      entityId: other.id,
    });
  });

  it("refuses to delete your own account", async () => {
    const admin = await adminAgent();
    const res = await admin.delete(`${USERS}/${admin.userId}`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("CONFLICT");
    expect(await prisma.adminUser.count()).toBe(1);
  });

  it("answers NOT_FOUND for an unknown account", async () => {
    const admin = await adminAgent();
    const res = await admin.delete(`${USERS}/nope`);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });

  it("answers IN_USE for an account named in the stock ledger", async () => {
    const admin = await adminAgent();
    const other = await createAdmin(EMAIL);
    const category = await prisma.category.create({ data: { name: "Caps", shortName: "Caps", slug: "caps" } });
    const product = await prisma.product.create({ data: { title: "Cap", slug: "cap", categoryId: category.id } });
    const variant = await prisma.variant.create({ data: { productId: product.id, sku: "AZ-1" } });
    await prisma.stockMovement.create({
      data: {
        variantId: variant.id,
        reason: "opening",
        quantity: 1,
        balanceAfter: 1,
        userId: other.id,
        requestId: "r1",
      },
    });

    const res = await admin.delete(`${USERS}/${other.id}`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("IN_USE");
    expect(await prisma.adminUser.count()).toBe(2);
  });
});
