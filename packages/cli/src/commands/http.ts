import { randomBytes } from "node:crypto";
import { resolve } from "path";
import type { Argv } from "yargs";
import { fail, isErr, ok, type Result } from "@binder/utils";
import { runtimeWithDb, type CommandHandlerWithDb } from "../runtime.ts";
import { types } from "../cli/types.ts";
import { startHttpServer } from "../http/index.ts";

const DEFAULT_PORT = 4000;
const DEFAULT_HOST = "127.0.0.1";

const UNIT_MS = { s: 1_000, m: 60_000, h: 3_600_000 };
// setTimeout() fires immediately when the delay is longer.
const MAX_TIMER_MS = 2 ** 31 - 1;

const parseIdleTimeout = (value: string): Result<number> => {
  const [, amount, unit] = /^(\d+)([smh])$/.exec(value) ?? [];
  const ms = Number(amount) * UNIT_MS[unit as keyof typeof UNIT_MS];
  if (ms > 0 && ms <= MAX_TIMER_MS) return ok(ms);
  return fail(
    "invalid-idle-timeout",
    `Invalid --idle-timeout '${value}'. Use a number with s, m or h, for example 10m (maximum 596h)`,
  );
};

type HttpArgs = {
  port?: number;
  host?: string;
  // string = path, false = --no-static (yargs negation), undefined = not set
  static?: string | false;
  auth?: boolean;
  idleTimeout?: string;
};

const httpHandler: CommandHandlerWithDb<HttpArgs> = async ({
  kg,
  log,
  config,
  fs,
  ui,
  args,
}) => {
  const idleTimeout =
    args.idleTimeout === undefined
      ? ok(undefined)
      : parseIdleTimeout(args.idleTimeout);
  if (isErr(idleTimeout)) return idleTimeout;

  const userConfig = (config as Record<string, unknown>).http as
    { port?: number; host?: string; static?: string } | undefined;

  const port = args.port ?? userConfig?.port ?? DEFAULT_PORT;
  const host = args.host ?? userConfig?.host ?? DEFAULT_HOST;

  // Resolve static dir:
  //   --no-static  → null (disabled)
  //   --static dir → absolute path (warn if missing)
  //   config       → absolute path
  //   default      → undefined (use built-in)
  let staticDir: string | null | undefined;

  if (args.static === false) {
    staticDir = null;
  } else if (args.static) {
    staticDir = resolve(config.paths.root, args.static);
  } else if (userConfig?.static) {
    staticDir = resolve(config.paths.root, userConfig.static);
  } else {
    staticDir = undefined; // fall back to built-in inside startHttpServer
  }

  const authToken = args.auth
    ? randomBytes(32).toString("base64url")
    : undefined;

  const result = await startHttpServer(
    { port, host, staticDir, authToken, idleTimeoutMs: idleTimeout.data },
    { kg, log, config, fs },
  );

  if (isErr(result)) return result;

  const { port: listeningPort, idle, stop } = result.data;

  const url = `http://${host}:${listeningPort}`;
  log.info(`HTTP server listening on ${url}`);
  ui.info(`Listening on ${url}`);
  // The token goes to stdout only, never to the log.
  if (authToken) ui.println(JSON.stringify({ url, token: authToken }));

  const { promise: stopRequested, resolve: requestStop } =
    Promise.withResolvers<void>();
  const onSignal = () => requestStop();
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  void idle.then(() => {
    ui.info(`Stopping after ${args.idleTimeout} without requests`);
    requestStop();
  });
  await stopRequested;

  log.info("HTTP server stopping");
  await stop();

  // A second signal must not interrupt the shutdown, but it must be able to end
  // a process that a request handler keeps alive afterwards.
  process.off("SIGINT", onSignal);
  process.off("SIGTERM", onSignal);

  return ok(undefined);
};

export const HttpCommand = types({
  command: "http",
  describe: "start HTTP server with JSON-RPC API and record browser",
  builder: (yargs: Argv) => {
    return yargs
      .option("port", {
        describe: `port to listen on, 0 for any free port (default: ${DEFAULT_PORT})`,
        type: "number",
        alias: "p",
      })
      .option("host", {
        describe: `host to bind to (default: ${DEFAULT_HOST})`,
        type: "string",
      })
      .option("static", {
        describe:
          "directory to serve static files from (default: built-in record browser)",
        type: "string",
      })
      .option("auth", {
        describe:
          "generate a token that every request must send, and print it with the URL as JSON",
        type: "boolean",
      })
      .option("idle-timeout", {
        describe:
          "stop the server after this long without requests, for example 10m",
        type: "string",
      });
    // --no-static is the yargs auto-negation of --static (sets static: false)
  },
  handler: runtimeWithDb(httpHandler, {
    logFile: "http.log",
    telemetryInterface: "cli",
  }),
});
