import { pinoHttp } from "pino-http";
import { logger } from "./logger.js";

/** Health checks and pictures arrive all day: they are logged only when they fail. */
const isNoise = (url: string) => url === "/api/v1/health" || url.startsWith("/media/");

/** One short line for each request: no headers, so the log stays small and holds no visitor details. */
export function requestLog() {
  return pinoHttp({
    logger,
    serializers: {
      req: ({ id, method, url }) => ({ id, method, url }),
      res: ({ statusCode }) => ({ statusCode }),
    },
    customLogLevel: (req, res, error) => {
      if (error || res.statusCode >= 500) return "error";
      if (res.statusCode >= 400) return "warn";
      return isNoise(req.url ?? "") ? "silent" : "info";
    },
  });
}
