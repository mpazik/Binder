import { join, relative } from "path";
import { Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import { csrf } from "hono/csrf";
import { serveStatic } from "@hono/node-server/serve-static";
import {
  type ErrorObject,
  isErr,
  tryCatch,
  type ResultAsync,
} from "@binder/utils";
import {
  FiltersSchema,
  QueryParamsSchema,
  TransactionInputSchema,
} from "@binder/repo";
import type {
  KnowledgeGraph,
  Transaction,
  TransactionHash,
} from "@binder/repo";
import { z } from "zod";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { formatReferences } from "../lib/reference.ts";
import { updateWithWarnings } from "../lib/update-with-warnings.ts";
import type { Logger } from "../log.ts";
import type { AppConfig } from "../config.ts";
import type { FileSystem } from "../lib/filesystem.ts";
import { getRecordBrowserDir } from "./record-browser.bun.ts";
import { listen, type HttpListener } from "./listen.ts";
import {
  DEFAULT_SERVER_FILES,
  findShadowedRoutes,
  loadServerModule,
} from "./serverModule.ts";

export type HttpServerConfig = {
  port: number;
  host: string;
  /**
   * undefined = use the built-in record browser
   * null      = disable static serving entirely
   * string    = serve from this path (warn if missing)
   */
  staticDir: string | null | undefined;
  authToken?: string;
  idleTimeoutMs?: number;
};

export type HttpServerDeps = {
  kg: KnowledgeGraph;
  log: Logger;
  config: AppConfig;
  fs: FileSystem;
};

const TransactionBodySchema = TransactionInputSchema.extend({
  previous: z
    .string()
    .transform((val) => val as TransactionHash)
    .optional(),
});

const RESERVED_QUERY_PARAMS = new Set(["limit", "after", "before", "orderBy"]);

type JsonContext = {
  json: (obj: unknown, status: ContentfulStatusCode) => Response;
};

const jsonError = (
  c: JsonContext,
  status: ContentfulStatusCode,
  message: string,
) => c.json({ error: message }, status);

const getValidationErrors = (error: ErrorObject): unknown[] | undefined => {
  const errors = (error.data as { errors?: unknown } | undefined)?.errors;
  return Array.isArray(errors) ? errors : undefined;
};

const jsonFailure = (
  c: JsonContext,
  status: ContentfulStatusCode,
  error: ErrorObject,
) =>
  c.json(
    {
      error: error.message ?? error.key,
      key: error.key,
      errors: getValidationErrors(error),
    },
    status,
  );

export const createHttpApp = (
  serverConfig: Omit<HttpServerConfig, "staticDir" | "serverModule"> & {
    staticDir: string | null;
  },
  deps: HttpServerDeps,
  serverApp: Hono | null = null,
): Hono => {
  const { kg, log, config } = deps;
  const app = new Hono();

  // Registered first so that it also covers server.ts routes and static files.
  if (serverConfig.authToken !== undefined) {
    const message = { error: "Missing or invalid bearer token" };
    app.use(
      bearerAuth({
        token: serverConfig.authToken,
        noAuthenticationHeader: { message },
        invalidAuthenticationHeader: { message },
        invalidToken: { message },
      }),
    );
  }

  // Browsers send form and plain text writes to other origins without a CORS
  // preflight. They always add Origin, so requests without it are not from a
  // foreign page, and csrf() would reject them.
  const rejectForeignOrigin = csrf();
  app.use((c, next) =>
    c.req.header("origin") === undefined
      ? next()
      : rejectForeignOrigin(c, next),
  );

  app.get("/api/schema", async (c) => {
    const namespace = c.req.query("namespace") ?? "record";
    const result = await kg.getSchema(namespace as any);
    if (isErr(result)) return jsonFailure(c, 500, result.error);
    return c.json(result.data);
  });

  app.get("/api/version", async (c) => {
    const result = await kg.version();
    if (isErr(result)) return jsonFailure(c, 500, result.error);
    return c.json(result.data);
  });

  app.get("/api/config", async (c) => {
    const result = await kg.search({}, "config");
    if (isErr(result)) return jsonFailure(c, 500, result.error);
    return c.json(result.data);
  });

  app.get("/api/config/:ref", async (c) => {
    const ref = c.req.param("ref");
    const result = await kg.fetchEntity(ref as any, undefined, "config");
    if (isErr(result)) return jsonFailure(c, 404, result.error);
    return c.json(result.data);
  });

  app.get("/api/records", async (c) => {
    const query = c.req.query();

    const rawFilters: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(query)) {
      if (!RESERVED_QUERY_PARAMS.has(k)) rawFilters[k] = v;
    }

    const filtersResult = FiltersSchema.safeParse(rawFilters);
    if (!filtersResult.success) {
      return jsonError(
        c,
        400,
        "Invalid filters: " + filtersResult.error.message,
      );
    }

    const limit = query.limit ? parseInt(query.limit, 10) : undefined;
    const orderBy = query.orderBy ? query.orderBy.split(",") : undefined;

    const result = await kg.search({
      filters: filtersResult.data,
      pagination: { limit, after: query.after, before: query.before },
      orderBy,
    });

    if (isErr(result)) return jsonFailure(c, 500, result.error);
    return c.json(result.data);
  });

  app.post("/api/records/search", async (c) => {
    const body = await tryCatch(() => c.req.json());
    if (isErr(body)) return jsonError(c, 400, "Invalid JSON body");

    const query = QueryParamsSchema.safeParse(body.data);
    if (!query.success)
      return jsonError(c, 400, "Invalid query: " + query.error.message);

    const result = await kg.search(query.data);
    if (isErr(result)) return jsonFailure(c, 500, result.error);
    return c.json(result.data);
  });

  // Relation uids are formatted to keys so the UI can render them as links.
  app.get("/api/records/:ref", async (c) => {
    const ref = c.req.param("ref");
    const result = await kg.fetchEntity(ref as any);
    if (isErr(result)) return jsonFailure(c, 404, result.error);
    const schemaResult = await kg.getRecordSchema();
    if (isErr(schemaResult)) return jsonFailure(c, 500, schemaResult.error);
    const formatted = await formatReferences(
      result.data as any,
      schemaResult.data,
      kg,
    );
    if (isErr(formatted)) return jsonFailure(c, 500, formatted.error);
    return c.json(formatted.data);
  });

  app.post("/api/transactions", async (c) => {
    const bodyResult = await tryCatch(() => c.req.json());
    if (isErr(bodyResult)) return jsonError(c, 400, "Invalid JSON body");

    const body = bodyResult.data;
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return jsonError(c, 400, "Request body must be a JSON object");
    }

    const parseResult = TransactionBodySchema.safeParse({
      author: config.author,
      ...body,
    });
    if (!parseResult.success) {
      return jsonError(
        c,
        400,
        "Invalid transaction: " + parseResult.error.message,
      );
    }

    const { previous, ...input } = parseResult.data;
    log.debug("HTTP transaction", {
      records: input.records?.length ?? 0,
      configs: input.configs?.length ?? 0,
    });

    const result = await updateWithWarnings(kg, input, { previous });
    if (isErr(result)) {
      const { key, message, data } = result.error;
      if (key === "version-mismatch") {
        const { transaction } = data as { transaction?: Transaction };
        return c.json({ error: message, key, transaction }, 409);
      }
      const status = getValidationErrors(result.error) ? 400 : 500;
      return jsonFailure(c, status, result.error);
    }
    const { transaction, warnings } = result.data;
    return c.json({ ...transaction, warnings }, 201);
  });

  // Mount user routes from server.ts after binder's /api/* so binder wins on
  // collisions, and before static so user API routes aren't shadowed by the
  // SPA index.html fallback.
  if (serverApp) app.route("/", serverApp);

  if (serverConfig.staticDir !== null) {
    // Block server module source files from being served as static assets,
    // even when the static dir contains them.
    for (const name of DEFAULT_SERVER_FILES) {
      app.get(`/${name}`, (c) => c.notFound());
    }

    const root = relative(process.cwd(), serverConfig.staticDir);
    app.use("/*", serveStatic({ root }));
    // Serve index.html for any unmatched route so client-side routing works
    app.use("/*", serveStatic({ root, path: "index.html" }));
  }

  return app;
};

export const startHttpServer = async (
  serverConfig: HttpServerConfig,
  deps: HttpServerDeps,
): ResultAsync<HttpListener> => {
  const { log, fs, config } = deps;
  const { port, host, staticDir, authToken, idleTimeoutMs } = serverConfig;

  // Resolve effective static dir.
  //   null              → static serving disabled
  //   user dir          → serve user files; look here for server.ts
  //   .binder/web       → workspace convention default; look here for server.ts
  //   built-in browser  → fallback default; no server.ts lookup (binder-owned)
  let effectiveStaticDir: string | null;
  let userStaticDir: string | null = null;

  if (staticDir === null) {
    effectiveStaticDir = null;
  } else if (staticDir === undefined) {
    const conventionDir = join(config.paths.root, ".binder", "web");
    if (await fs.exists(conventionDir)) {
      effectiveStaticDir = conventionDir;
      userStaticDir = conventionDir;
    } else {
      const browserDir = await getRecordBrowserDir();
      if (isErr(browserDir)) return browserDir;
      effectiveStaticDir = browserDir.data;
    }
  } else {
    const exists = await fs.exists(staticDir);
    if (!exists) {
      log.warn("Static directory does not exist, disabling static serving", {
        staticDir,
      });
      effectiveStaticDir = null;
    } else {
      effectiveStaticDir = staticDir;
      userStaticDir = staticDir;
    }
  }

  // Look for server.ts inside the user-provided static dir only. The built-in
  // record browser dir is binder-owned and never scanned.
  let serverApp: Hono | null = null;
  let serverModulePath: string | null = null;
  if (userStaticDir) {
    for (const name of DEFAULT_SERVER_FILES) {
      const candidate = join(userStaticDir, name);
      if (await fs.exists(candidate)) {
        serverModulePath = candidate;
        break;
      }
    }
  }

  if (serverModulePath) {
    const loaded = await loadServerModule(deps, serverModulePath);
    if (isErr(loaded)) return loaded;
    serverApp = loaded.data;
    const shadowed = findShadowedRoutes(serverApp);
    if (shadowed.length > 0) {
      log.warn(
        "Server module routes shadowed by binder built-ins (binder wins)",
        { routes: shadowed },
      );
    }
    log.info("Loaded server module", {
      path: serverModulePath,
      routes: serverApp.routes.length,
    });
  }

  const app = createHttpApp(
    { port, host, staticDir: effectiveStaticDir, authToken },
    deps,
    serverApp,
  );
  const listening = await listen(app, { port, host, idleTimeoutMs });
  if (isErr(listening)) return listening;

  log.info("HTTP server started", {
    port: listening.data.port,
    host,
    staticDir: effectiveStaticDir ?? "disabled",
    serverModule: serverModulePath ?? "none",
    auth: authToken === undefined ? "none" : "token",
  });

  return listening;
};
