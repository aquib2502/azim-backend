import { z } from "zod";

/** Emails are stored and looked up in lower case. */
export const normalisedEmail = z.string().trim().toLowerCase();
export const newPassword = z.string().min(12, "Use at least 12 characters");

export const createUserSchema = z.object({
  email: normalisedEmail.pipe(z.email("Enter a valid email address")),
  password: newPassword,
});

export const userParamsSchema = z.object({ id: z.string() });

export type CreateUserInput = z.infer<typeof createUserSchema>;
