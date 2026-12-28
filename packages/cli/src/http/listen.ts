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
  stop: () => Promise<void>;
};

export const listen = async (
  app: Hono,
  { port, host }: { port: number; host: string },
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
