import { resolve } from "node:path";
import type { Plugin } from "vite";

/** Set by the visual CLI on the shared server; its value is the workbench name. */
export const serverEnvironment = "VISUAL_SERVER";
export const identityHeader = "x-visual-server";
export const stopPath = "/__visual/stop";

/**
 * Turns a development server started for visual review into the shared visual server:
 * it identifies itself, stops on request, and exits after 15 minutes without requests.
 * Has no effect on ordinary development servers.
 */
export function visualServer(): Plugin {
  return {
    name: "visual-server",
    apply: "serve",
    config(config) {
      // Snapshots and logs change during runs; watching them reloads open pages. The absolute
      // path keeps a parent directory with the same name, such as /tmp, from matching.
      if (!process.env[serverEnvironment]) return;
      const snapshots = resolve(config.root ?? process.cwd(), "snapshots");
      return { server: { watch: { ignored: [`${snapshots}/**`] } } };
    },
    configureServer(server) {
      const name = process.env[serverEnvironment];
      if (!name) return;
      // VISUAL_IDLE_MINUTES shortens the idle limit, for example to test the shutdown.
      const minutes = Number(process.env.VISUAL_IDLE_MINUTES);
      const idleLimit =
        (Number.isFinite(minutes) && minutes > 0 ? minutes : 15) * 60_000;
      let lastRequest = Date.now();
      function shutdown(): void {
        clearInterval(timer);
        void server.close().finally(() => process.exit(0));
      }
      const timer = setInterval(
        () => {
          if (Date.now() - lastRequest >= idleLimit) shutdown();
        },
        Math.min(60_000, idleLimit / 4),
      );
      server.middlewares.use((request, response, next) => {
        lastRequest = Date.now();
        response.setHeader(identityHeader, name);
        if (request.method === "POST" && request.url === stopPath) {
          response.end("Stopping\n");
          shutdown();
          return;
        }
        next();
      });
    },
  };
}
