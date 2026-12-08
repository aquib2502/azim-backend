import { z } from "zod";

/** Every string from a client starts here: PostgreSQL cannot store the NUL character. */
export const text = z.string().refine((value) => !value.includes("\u0000"), "Must not contain the NUL character");

export const id = text.min(1).max(100);

export const idParamsSchema = z.object({ id });
