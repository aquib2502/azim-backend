import { pino, type DestinationStream, type LevelWithSilent } from "pino";
import { env } from "../config/env.js";

const redact = [
  "req.headers.cookie",
  "req.headers.authorization",
  'req.headers["x-csrf-token"]',
  'req.headers["x-internal-key"]',
  'res.headers["set-cookie"]',
];

export function createLogger(level: LevelWithSilent, destination?: DestinationStream) {
  return pino({ level, redact }, destination);
}

export const logger = createLogger(env.NODE_ENV === "test" ? "silent" : "info");
