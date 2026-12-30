import { join, relative } from "path";
import { type Context, Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import { csrf } from "hono/csrf";
import { serveStatic } from "@hono/node-server/serve-static";
import {
  type ErrorObject,
  fail,
  isErr,
  ok,
  tryCatch,
  type ResultAsync,
} from "@binder/utils";
import {
  FiltersSchema,
  normalizeEntityRef,
  QueryParamsSchema,
  TransactionInputSchema,
} from "@binder/repo";
import type {
  EntityRef,
  Fieldset,
  KnowledgeGraph,
  Namespace,
  QueryParams,
  Transaction,
  TransactionHash,
} from "@binder/repo";
import { z } from "zod";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { formatReferences } from "../lib/reference.ts";
import { createStages } from "../lib/stages.ts";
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

const PreviousSchema = z
  .string()
  .transform((val) => val as TransactionHash)
  .optional();

const TransactionBodySchema = TransactionInputSchema.extend({
  previous: PreviousSchema,
});

/** Without an author, a stage keeps its own. */
const StageEditBodySchema = TransactionInputSchema.partial({
  author: true,
}).extend({
  hash: z.string().optional(),
  previous: PreviousSchema,
  unstage: z.array(z.string().transform((val) => val as EntityRef)).optional(),
});

const StageApplyBodySchema = z.object({ hash: z.string() });

const ERROR_STATUS: Record<string, ContentfulStatusCode> = {
  "invalid-stage-name": 400,
  "stage-edit-unsupported": 400,
  "stage-change-ambiguous": 400,
  "stage-not-found": 404,
  "stage-change-not-found": 404,
  "entity-not-found": 404,
  "transaction-not-found": 404,
  "stage-changed": 409,
  "stage-conflict": 409,
  "stage-empty": 409,
  "version-mismatch": 409,
};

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

const jsonFailureByKey = (c: JsonContext, error: ErrorObject) =>
  jsonFailure(
    c,
    ERROR_STATUS[error.key] ?? (getValidationErrors(error) ? 400 : 500),
    error,
  );

type JsonRequest = { json: () => Promise<unknown> };

const readSearchQuery = async (req: JsonRequest): ResultAsync<QueryParams> => {
  const body = await tryCatch(() => req.json());
  if (isErr(body)) return fail("invalid-body", "Invalid JSON body");
  const query = QueryParamsSchema.safeParse(body.data);
  return query.success
    ? ok(query.data)
    : fail("invalid-body", "Invalid query: " + query.error.message);
};

const readJsonObject = async (req: JsonRequest): ResultAsync<object> => {
  const body = await tryCatch(() => req.json());
  if (isErr(body)) return fail("invalid-body", "Invalid JSON body");
  if (
    typeof body.data !== "object" ||
    body.data === null ||
    Array.isArray(body.data)
  )
    return fail("invalid-body", "Request body must be a JSON object");
  return ok(body.data);
};

export const createHttpApp = (
  serverConfig: Omit<HttpServerConfig, "staticDir" | "serverModule"> & {
    staticDir: string | null;
  },
  deps: HttpServerDeps,
  serverApp: Hono | null = null,
): Hono => {
  const { kg, log, config } = deps;
  const stages = createStages(deps);
  const app = new Hono();

  const fetchRecordWithRelationKeys = async (
    ref: EntityRef,
  ): ResultAsync<Fieldset> => {
    const record = await kg.fetchEntity(ref);
    if (isErr(record)) return record;
    const schema = await kg.getRecordSchema();
    if (isErr(schema)) return schema;
    return formatReferences(record.data as any, schema.data, kg);
  };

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

  app.get("/api/version", async (c) => {
    const result = await kg.version();
    if (isErr(result)) return jsonFailure(c, 500, result.error);
    return c.json(result.data);
  });

  const addReadRoutes = (
    path: string,
    readInServedState: <T>(
      c: Context,
      read: () => ResultAsync<T>,
    ) => ResultAsync<T>,
  ) => {
    const respond = async (c: Context, read: () => ResultAsync<object>) => {
      const result = await readInServedState(c, read);
      if (isErr(result)) return jsonFailureByKey(c, result.error);
      return c.json(result.data);
    };

    app.get(`${path}/schema`, (c) =>
      respond(c, () =>
        kg.getSchema((c.req.query("namespace") ?? "record") as Namespace),
      ),
    );

    app.get(`${path}/config`, (c) => respond(c, () => kg.search({}, "config")));

    app.get(`${path}/config/:ref`, (c) =>
      respond(c, () =>
        kg.fetchEntity(c.req.param("ref") as EntityRef, undefined, "config"),
      ),
    );

    app.get(`${path}/records`, async (c) => {
      const query = c.req.query();

      const rawFilters: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(query)) {
        if (!RESERVED_QUERY_PARAMS.has(k)) rawFilters[k] = v;
      }

      const filters = FiltersSchema.safeParse(rawFilters);
      if (!filters.success)
        return jsonError(c, 400, "Invalid filters: " + filters.error.message);

      const limit = query.limit ? parseInt(query.limit, 10) : undefined;
      const orderBy = query.orderBy ? query.orderBy.split(",") : undefined;

      return respond(c, () =>
        kg.search({
          filters: filters.data,
          pagination: { limit, after: query.after, before: query.before },
          orderBy,
        }),
      );
    });

    app.post(`${path}/records/search`, async (c) => {
      const query = await readSearchQuery(c.req);
      if (isErr(query)) return jsonError(c, 400, query.error.message!);
      return respond(c, () => kg.search(query.data));
    });

    app.get(`${path}/records/:ref`, (c) =>
      respond(c, () =>
        fetchRecordWithRelationKeys(c.req.param("ref") as EntityRef),
      ),
    );
  };

  addReadRoutes("/api", (_, read) => read());
  addReadRoutes("/api/stages/:name", (c, read) =>
    stages.preview(c.req.param("name")!, read),
  );

  app.post("/api/transactions", async (c) => {
    const body = await readJsonObject(c.req);
    if (isErr(body)) return jsonError(c, 400, body.error.message!);

    const parseResult = TransactionBodySchema.safeParse({
      author: config.author,
      ...body.data,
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

  app.get("/api/transactions/:ref", async (c) => {
    const transaction = await kg.fetchTransaction(
      normalizeEntityRef<"transaction">(c.req.param("ref")),
    );
    if (isErr(transaction)) return jsonFailureByKey(c, transaction.error);
    return c.json(transaction.data);
  });

  app.get("/api/stages", async (c) => {
    const summaries = await stages.list();
    if (isErr(summaries)) return jsonFailureByKey(c, summaries.error);
    return c.json(summaries.data);
  });

  app.get("/api/stages/:name", async (c) => {
    const stage = await stages.read(c.req.param("name"));
    if (isErr(stage)) return jsonFailureByKey(c, stage.error);
    return c.json(stage.data);
  });

  app.patch("/api/stages/:name", async (c) => {
    const body = await readJsonObject(c.req);
    if (isErr(body)) return jsonError(c, 400, body.error.message!);
    const edit = StageEditBodySchema.safeParse(body.data);
    if (!edit.success)
      return jsonError(c, 400, "Invalid transaction: " + edit.error.message);

    const { hash, previous, unstage, ...input } = edit.data;
    const edited = await stages.edit(c.req.param("name"), [input], {
      hash,
      previous,
      unstage,
    });
    if (isErr(edited)) return jsonFailureByKey(c, edited.error);
    return c.json(edited.data.stage);
  });

  app.delete("/api/stages/:name", async (c) => {
    const discarded = await stages.discard(c.req.param("name"), {
      hash: c.req.query("hash"),
    });
    if (isErr(discarded)) return jsonFailureByKey(c, discarded.error);
    return c.body(null, 204);
  });

  app.post("/api/stages/:name/validate", async (c) => {
    const transaction = await stages.validate(c.req.param("name"));
    if (isErr(transaction)) return jsonFailureByKey(c, transaction.error);
    return c.json(transaction.data);
  });

  app.post("/api/stages/:name/apply", async (c) => {
    const body = await readJsonObject(c.req);
    if (isErr(body)) return jsonError(c, 400, body.error.message!);
    const reviewed = StageApplyBodySchema.safeParse(body.data);
    if (!reviewed.success)
      return jsonError(
        c,
        400,
        "Send the `hash` of the stage that was reviewed. GET /api/stages/:name returns it.",
      );

    const outcome = await stages.apply(c.req.param("name"), reviewed.data);
    if (isErr(outcome)) return jsonFailureByKey(c, outcome.error);
    const { transaction, warnings } = outcome.data;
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
