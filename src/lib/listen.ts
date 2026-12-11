import type { Express } from "express";
import type { Server } from "node:http";

/**
 * The store's and the admin's servers reuse their connections to the API. Node closes an idle one
 * after 5 seconds, and a request sent just then fails with ECONNRESET, which the visitor sees as a 500.
 */
const KEEP_ALIVE_MS = 65_000;

export function listen(app: Express, port: number, callback?: (error?: Error) => void): Server {
  const server = app.listen(port, callback);
  server.keepAliveTimeout = KEEP_ALIVE_MS;
  server.headersTimeout = KEEP_ALIVE_MS + 1000;
  return server;
}
