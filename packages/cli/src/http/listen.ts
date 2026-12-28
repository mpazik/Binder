import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createAdaptorServer } from "@hono/node-server";
import type { Hono } from "hono";
import {
  createError,
  isErr,
  ok,
  tryCatch,
  type ResultAsync,
} from "@binder/utils";

const SHUTDOWN_TIMEOUT_MS = 5_000;

export type HttpListener = {
  port: number;
  idle: Promise<void>;
  stop: () => Promise<void>;
};

const waitForIdle = (server: Server, timeoutMs: number): Promise<void> =>
  new Promise((resolve) => {
    let activeRequests = 0;
    let timer: NodeJS.Timeout;
    const startTimer = () => {
      timer = setTimeout(resolve, timeoutMs);
      // The timer must not keep the process alive after a shutdown by signal.
      timer.unref();
    };
    server.on("request", (_request, response) => {
      activeRequests += 1;
      clearTimeout(timer);
      response.once("close", () => {
        activeRequests -= 1;
        if (activeRequests === 0) startTimer();
      });
    });
    startTimer();
  });

export const listen = async (
  app: Hono,
  {
    port,
    host,
    idleTimeoutMs,
  }: { port: number; host: string; idleTimeoutMs?: number },
): ResultAsync<HttpListener> => {
  const server = createAdaptorServer({
    fetch: app.fetch,
    hostname: host,
  }) as Server;

  const listening = await tryCatch(
    new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.off("error", reject);
        resolve();
      });
    }),
    (error) =>
      createError(
        "http-listen-failed",
        `Cannot listen on ${host}:${port}: ${error instanceof Error ? error.message : String(error)}`,
        { data: { host, port } },
      ),
  );
  if (isErr(listening)) return listening;

  return ok({
    port: (server.address() as AddressInfo).port,
    idle:
      idleTimeoutMs === undefined
        ? new Promise(() => {})
        : waitForIdle(server, idleTimeoutMs),
    stop: () =>
      new Promise((resolve) => {
        const deadline = setTimeout(() => {
          server.closeAllConnections();
          // Bun keeps the connections open and does not call the `close` callback.
          resolve();
        }, SHUTDOWN_TIMEOUT_MS);
        server.close(() => {
          clearTimeout(deadline);
          resolve();
        });
      }),
  });
};
