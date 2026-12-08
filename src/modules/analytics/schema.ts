import { z } from "zod";
import { dayCount } from "../../lib/dates.js";
import { day } from "../inventory/schema.js";

const MAX_DAYS = 366;

export const analyticsQuerySchema = z.object({ from: day, to: day }).superRefine(({ from, to }, ctx) => {
  if (from > to) {
    ctx.addIssue({ code: "custom", path: ["to"], message: "Must not be before from" });
  } else if (dayCount(from, to) > MAX_DAYS) {
    ctx.addIssue({ code: "custom", path: ["to"], message: `Choose at most ${MAX_DAYS} days` });
  }
});
