import { z } from "zod";
import { text } from "../../lib/strings.js";

/** Emails are stored and looked up in lower case. */
export const normalisedEmail = text.trim().toLowerCase();
export const newPassword = text.min(12, "Use at least 12 characters");

export const createUserSchema = z.object({
  email: normalisedEmail.pipe(z.email("Enter a valid email address")),
  password: newPassword,
});

export type CreateUserInput = z.infer<typeof createUserSchema>;
