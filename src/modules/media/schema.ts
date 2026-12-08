import { z } from "zod";
import { text } from "../../lib/strings.js";

const alt = text.trim().max(300);

/** The text fields beside the file. */
export const uploadSchema = z.object({ alt: alt.default("") });

export const updateMediaSchema = z.object({ alt });
