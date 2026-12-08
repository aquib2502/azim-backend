import { z } from "zod";

/** Every string from a client starts here: PostgreSQL cannot store the NUL character. */
export const text = z.string().refine((value) => !value.includes("\u0000"), "Must not contain the NUL character");

export const id = text.min(1).max(100);

export const idParamsSchema = z.object({ id });

/** For Prisma's contains: it passes LIKE wildcards through, and a search means them literally. */
export const likeLiteral = (value: string) => value.replace(/[\\%_]/g, "\\$&");
