import { Prisma } from "../../generated/prisma/client.js";
import { audit } from "../../lib/audit.js";
import { AppError } from "../../lib/errors.js";
import { prisma } from "../../lib/prisma.js";
import { hashPassword } from "../auth/password.js";
import type { AdminIdentity } from "../auth/session.js";
import type { CreateUserInput } from "./schema.js";

const identity = { id: true, email: true } as const;

export function listUsers(): Promise<AdminIdentity[]> {
  return prisma.adminUser.findMany({ select: identity, orderBy: { createdAt: "asc" } });
}

/** actorId is null when the account is created from the command line. */
export async function createUser({ email, password }: CreateUserInput, actorId: string | null): Promise<AdminIdentity> {
  const passwordHash = await hashPassword(password);
  return prisma.$transaction(async (tx) => {
    // A duplicate email is a unique violation, which the error handler answers with CONFLICT.
    const user = await tx.adminUser.create({ data: { email, passwordHash }, select: identity });
    await audit(tx, actorId, "create", "AdminUser", user.id);
    return user;
  });
}

export async function deleteUser(id: string, actorId: string): Promise<void> {
  if (id === actorId) throw new AppError("CONFLICT", "You cannot delete your own account");

  try {
    await prisma.$transaction(async (tx) => {
      // Their sessions go with them.
      const { count } = await tx.adminUser.deleteMany({ where: { id } });
      if (count === 0) throw new AppError("NOT_FOUND", "Account not found");
      await audit(tx, actorId, "delete", "AdminUser", id);
    });
  } catch (error) {
    // The only foreign key that refuses the delete is the stock ledger's.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
      throw new AppError("IN_USE", "This account has stock history and cannot be deleted");
    }
    throw error;
  }
}
