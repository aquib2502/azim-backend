import type { Prisma } from "../generated/prisma/client.js";

/**
 * Records an admin write. Pass the transaction of that write, so neither exists without the other.
 * userId is null for system actions such as seeding.
 */
export async function audit(
  tx: Prisma.TransactionClient,
  userId: string | null,
  action: string,
  entity: string,
  entityId: string,
): Promise<void> {
  await tx.auditLog.create({ data: { userId, action, entity, entityId } });
}
