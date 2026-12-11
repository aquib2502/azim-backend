import { once } from "node:events";
import { createConnection, type AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { listen } from "../src/lib/listen.js";
import { prisma } from "../src/lib/prisma.js";

const server = listen(createApp(), 0);

afterAll(async () => {
  server.closeAllConnections();
  server.close();
  await prisma.$disconnect();
});

describe("listen", () => {
  it("keeps an idle connection longer than the store's and admin's proxies reuse one", () => {
    expect(server.keepAliveTimeout).toBe(65_000);
    // Node counts the headers of a reused connection against this, so it has to be the longer one.
    expect(server.headersTimeout).toBeGreaterThan(server.keepAliveTimeout);
  });

  it("answers a second request on a connection left idle past Node's own 5 seconds", async () => {
    if (!server.listening) await once(server, "listening");
    const socket = createConnection((server.address() as AddressInfo).port, "127.0.0.1");
    let received = "";
    socket.setEncoding("utf8").on("data", (text: string) => (received += text));
    const ask = () => socket.write("GET /api/v1/nope HTTP/1.1\r\nHost: api\r\n\r\n");
    const answers = () => received.split("HTTP/1.1 404").length - 1;

    await once(socket, "connect");
    ask();
    await expect.poll(answers).toBe(1);
    await sleep(7000);
    expect(socket.readyState).toBe("open");
    ask();
    await expect.poll(answers).toBe(2);
    socket.destroy();
  }, 15_000);
});
