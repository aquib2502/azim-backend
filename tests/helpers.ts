import { randomUUID } from "node:crypto";
import argon2 from "argon2";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";

export const PASSWORD = "correct horse battery";

/** Empties every table. TRUNCATE does not fire the row triggers that protect the stock ledger. */
export async function resetDb(): Promise<void> {
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  const names = tables.map(({ tablename }) => `"${tablename}"`).join(", ");
  if (names) await prisma.$executeRawUnsafe(`TRUNCATE ${names} RESTART IDENTITY CASCADE`);
}

export async function createAdmin(email = `${randomUUID()}@example.com`, password = PASSWORD) {
  const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
  return prisma.adminUser.create({ data: { email, passwordHash } });
}

/** A new admin, logged in through the API, with the cookie and CSRF header already set. */
export async function adminAgent() {
  const user = await createAdmin();
  const agent = request.agent(createApp());
  const res = await agent.post("/api/v1/admin/auth/login").send({ email: user.email, password: PASSWORD });
  if (res.status !== 200) throw new Error(`Test login failed: ${res.status} ${res.text}`);
  const csrfToken: string = res.body.csrfToken;

  return {
    userId: user.id,
    get: (url: string) => agent.get(url).set("x-csrf-token", csrfToken),
    post: (url: string) => agent.post(url).set("x-csrf-token", csrfToken),
    patch: (url: string) => agent.patch(url).set("x-csrf-token", csrfToken),
    put: (url: string) => agent.put(url).set("x-csrf-token", csrfToken),
    delete: (url: string) => agent.delete(url).set("x-csrf-token", csrfToken),
  };
}
