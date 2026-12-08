import { audit } from "../../lib/audit.js";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../lib/prisma.js";
import { hashPassword, verifyPassword } from "./password.js";
import type { ChangePasswordInput, LoginInput } from "./schema.js";
import { expiryFromNow, hashToken, newToken } from "./session.js";

// One message for every reason, so the answer does not reveal which emails have accounts.
const badCredentials = () => new AppError("UNAUTHENTICATED", "Wrong email or password");

export async function login({ email, password }: LoginInput) {
  const user = await prisma.adminUser.findUnique({ where: { email } });
  const matches = await verifyPassword(user?.passwordHash, password);
  if (!user || !matches) throw badCredentials();

  const token = newToken();
  const csrfToken = newToken();
  await prisma.$transaction(async (tx) => {
    // Hold the account still: a password change or deletion since the check above must win,
    // and one that starts now must wait and then end this session too.
    const [current] = await tx.$queryRaw<{ passwordHash: string }[]>`
      SELECT "passwordHash" FROM "AdminUser" WHERE "id" = ${user.id} FOR SHARE`;
    if (current?.passwordHash !== user.passwordHash) throw badCredentials();

    const session = await tx.session.create({
      data: { tokenHash: hashToken(token), csrfToken, userId: user.id, expiresAt: expiryFromNow() },
    });
    await audit(tx, user.id, "login", "Session", session.id);
  });

  return { token, csrfToken, user: { id: user.id, email: user.email } };
}

export async function logout(sessionId: string, userId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.session.deleteMany({ where: { id: sessionId } });
    await audit(tx, userId, "logout", "Session", sessionId);
  });
}

/** Keeps the session that asked for the change and ends every other session of this user. */
export async function changePassword(userId: string, sessionId: string, input: ChangePasswordInput): Promise<void> {
  const { passwordHash } = await prisma.adminUser.findUniqueOrThrow({ where: { id: userId } });
  if (!(await verifyPassword(passwordHash, input.currentPassword))) {
    // Not UNAUTHENTICATED: the session is fine, one field is wrong.
    throw new AppError("VALIDATION", "Invalid input", { currentPassword: "Wrong password" });
  }

  const newHash = await hashPassword(input.newPassword);
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.adminUser.updateMany({
      where: { id: userId, passwordHash },
      data: { passwordHash: newHash },
    });
    if (count === 0) throw new AppError("CONFLICT", "The password was changed at the same time. Try again");
    await tx.session.deleteMany({ where: { userId, id: { not: sessionId } } });
    await audit(tx, userId, "password", "AdminUser", userId);
  });
}
