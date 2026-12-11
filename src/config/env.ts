import { config } from "dotenv";
import { isIP } from "node:net";
import { z } from "zod";

config({ quiet: true });

const origin = z.string().refine((value) => URL.canParse(value) && new URL(value).origin === value, {
  error: "Each origin must look like https://example.com, with no path or trailing slash",
});

/** A proxy name Express knows, an address, or an address range such as 10.0.0.0/8. */
function isProxy(value: string): boolean {
  if (["loopback", "linklocal", "uniquelocal"].includes(value)) return true;
  const [address = "", bits, ...rest] = value.split("/");
  const version = isIP(address);
  if (!version || rest.length) return false;
  return bits === undefined || (/^\d{1,3}$/.test(bits) && Number(bits) <= (version === 4 ? 32 : 128));
}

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
  // A hop count or "true" would believe a visitor about their own address.
  TRUST_PROXY: emptyAsUnset(
    z
      .string()
      .default("loopback, uniquelocal")
      .refine((value) => value.split(",").every((item) => isProxy(item.trim())), {
        error: "Use loopback, linklocal, uniquelocal, addresses or ranges such as 10.0.0.0/8",
      }),
  ),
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
