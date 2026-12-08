import { config } from "dotenv";
import { z } from "zod";

config({ quiet: true });

const origin = z.string().refine((value) => URL.canParse(value) && new URL(value).origin === value, {
  error: "Each origin must look like https://example.com, with no path or trailing slash",
});

/** A variable set to nothing, as Compose passes an unset one, counts as not set. */
const emptyAsUnset = <T extends z.ZodType>(schema: T) => z.preprocess((value) => value || undefined, schema);

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  UPLOAD_DIR: z.string().min(1).default("./uploads"),
  ALLOWED_ORIGINS: z
    .string()
    .transform((value) => value.split(",").map((item) => item.trim()))
    .pipe(z.array(origin)),
  // Which hops may name the client in X-Forwarded-For; Express's "trust proxy" setting.
  TRUST_PROXY: emptyAsUnset(z.string().default("loopback, uniquelocal")),
  // Lets the store's server past the /store rate limit, and nothing else.
  INTERNAL_API_KEY: emptyAsUnset(z.string().min(32).optional()),
});

export function parseEnv(source: NodeJS.ProcessEnv) {
  const result = schema.safeParse(source);
  if (!result.success) {
    throw new Error(`Invalid environment variables:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

export const env = parseEnv(process.env);
