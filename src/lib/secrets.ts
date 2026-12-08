import { createHash, timingSafeEqual } from "node:crypto";

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Compares in constant time. Digests have one length, so not even the secret's length shows. */
export const secretEquals = (sent: string, expected: string) => timingSafeEqual(digest(sent), digest(expected));
