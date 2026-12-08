import { randomBytes } from "node:crypto";
import argon2 from "argon2";

export const hashPassword = (password: string) => argon2.hash(password, { type: argon2.argon2id });

// Stands in for the hash of an account that does not exist, so that answering takes as long.
const dummyHash = hashPassword(randomBytes(32).toString("hex"));

export async function verifyPassword(hash: string | undefined, password: string): Promise<boolean> {
  const matches = await argon2.verify(hash ?? (await dummyHash), password);
  return hash !== undefined && matches;
}
