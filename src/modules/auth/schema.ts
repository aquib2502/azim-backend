import { z } from "zod";
import { text } from "../../lib/strings.js";
import { newPassword, normalisedEmail } from "../users/schema.js";

// Login only asks for something to be typed: the account rules are not repeated to a stranger.
export const loginSchema = z.object({ email: normalisedEmail.pipe(z.string().min(1)), password: text.min(1) });

export const changePasswordSchema = z.object({ currentPassword: text.min(1), newPassword });

export type LoginInput = z.infer<typeof loginSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
