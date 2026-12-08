import { spawnSync } from "node:child_process";
import argon2 from "argon2";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/lib/prisma.js";
import { resetDb } from "./helpers.js";

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

const PASSWORD = "typed at the prompt";

function createAdminScript(args: string[], input: string) {
  const result = spawnSync(process.execPath, ["--import", "tsx", "scripts/create-admin.ts", ...args], {
    input,
    encoding: "utf8",
    timeout: 30_000,
  });
  return { status: result.status, output: result.stdout + result.stderr };
}

describe("admin:create", () => {
  it("creates an account from the typed password without printing it", async () => {
    const { status, output } = createAdminScript(["Owner@Example.com"], `${PASSWORD}\n${PASSWORD}\n`);
    expect(output).toContain("owner@example.com");
    expect(output).not.toContain(PASSWORD);
    expect(status).toBe(0);

    const user = await prisma.adminUser.findUniqueOrThrow({ where: { email: "owner@example.com" } });
    expect(await argon2.verify(user.passwordHash, PASSWORD)).toBe(true);
    expect(await prisma.auditLog.findMany()).toMatchObject([
      { userId: null, action: "create", entity: "AdminUser", entityId: user.id },
    ]);
  });

  it.each([
    ["a password under 12 characters", ["owner@example.com"], "elevenchars\nelevenchars\n", /at least 12/],
    ["two different passwords", ["owner@example.com"], `${PASSWORD}\n${PASSWORD}!\n`, /do not match/],
    ["no input", ["owner@example.com"], "", /No password/],
    ["a password given as an argument", ["owner@example.com", PASSWORD], "", /Usage/],
    ["no email", [], "", /Usage/],
    ["a bad email", ["nope"], "", /email/i],
  ])("refuses %s", async (_name, args, input, message) => {
    const { status, output } = createAdminScript(args, input);
    expect(output).toMatch(message);
    expect(output).not.toContain(PASSWORD);
    expect(status).toBe(1);
    expect(await prisma.adminUser.count()).toBe(0);
  });

  // Two runs of the script, which together can pass the default 5 seconds.
  it("says when the account already exists", { timeout: 30_000 }, async () => {
    const input = `${PASSWORD}\n${PASSWORD}\n`;
    createAdminScript(["owner@example.com"], input);
    const { status, output } = createAdminScript(["owner@example.com"], input);
    expect(status).toBe(1);
    expect(output).toMatch(/already exists/);
    expect(await prisma.adminUser.count()).toBe(1);
  });
});
