---
key: http-server
title: HTTP Server
tags: [ guide, http ]
---

# HTTP Server

## Overview

`binder http` starts a local HTTP server with three things:
- A **JSON API** over the knowledge graph — query records, read schema, apply transactions.
- A **static file server** for a UI — the built-in record browser by default, your own assets when you opt in.
- An **extension hook** (`server.ts`) for adding custom routes in the same process. Colocated with the static dir.

Use it when you want a browser UI on top of binder, when an integration speaks HTTP rather than MCP/CLI, or when a small piece of logic should live next to the data without spinning up a second process.

## Running the server

```bash
binder http              # http://127.0.0.1:4000
binder http --port 8080
binder http --host 0.0.0.0 --port 4000
binder http --root /home/me/notes
```

Flags:
- `--root <path>` — serve the workspace at exactly this path. See [Selecting the workspace](#selecting-the-workspace)
- `--port, -p` — port to bind (default `4000`). With `0`, the system selects a free port
- `--host` — host to bind (default `127.0.0.1`)
- `--static <dir>` — serve static files from `<dir>` instead of the built-in record browser
- `--no-static` — disable static serving entirely (API-only mode)
- `--auth` — generate a token that every request must send. See [Authentication](#authentication)
- `--idle-timeout <time>` — stop the server after this long without requests, for example `30s`, `10m` or `1h`. Without it, the server runs until you stop it

If no `--static` is given and `.binder/web/` exists, it is used automatically. Otherwise the built-in record browser is served.

Config (in `.binder/config.yaml`):

```yaml
http:
  port: 4000
  host: 127.0.0.1
  static: ./public
```

CLI flags override config values.

`Listening on <url>` appears on stderr when the server accepts requests, and shows the port in use. If the port is not available, the command exits with an error.

On `SIGINT` or `SIGTERM`, the server waits up to 5 seconds for active requests, then closes the remaining connections. A client that loses its connection during a transaction cannot know if the transaction was saved.

With `--idle-timeout`, the server stops in the same way and exits with code `0`. The time starts again when a request completes, and an active request never counts as idle. All requests count, also those without a valid token.

### Selecting the workspace

Without `--root`, the server uses the workspace of the current directory, or of its nearest parent directory that has one.

When another program starts the server, use `--root`. The command then serves the workspace at that path, or exits with an error. It does not search parent directories, and it ignores the current directory and `BINDER_WORKSPACE`. Plugins, hooks and relative `--static` paths belong to the selected workspace.

The path must be absolute. You cannot use `--root` together with `--cwd`.

## Authentication

By default, the server accepts every request. With `--auth`, it generates a new token at each start and rejects requests that do not send it. The flag takes no value, so the token does not appear in the process list.

Use it when another program starts the server:

```bash
binder http --root /home/me/notes --auth --host 127.0.0.1 --port 0 --no-static --idle-timeout 10m
```

With `--idle-timeout`, no server stays behind if the other program crashes. That program must start the server again when it has stopped, and use the new URL and token.

When the server accepts requests, it prints one JSON line to stdout:

```json
{"url":"http://127.0.0.1:53124","token":"<token>"}
```

Workspace plugins and hooks can also write to stdout, so look for the line that has `url` and `token`. The token is not written to the Binder log. Do not log the stdout of this command.

Send the token in the `Authorization` header:

```bash
curl -H "Authorization: Bearer $TOKEN" "$URL/api/records"
```

The token is required for all routes: the JSON API, `server.ts` routes and static files. A request without a valid token gets HTTP `401`, or `400` when the header is malformed. The built-in record browser does not send a token, so it does not work with this flag.

## JSON API

All endpoints return JSON. Errors are `{ "error": "<message>" }` with an HTTP error status. An error from the knowledge graph also has a `key`, such as `entity-not-found`.

### `GET /api/schema`

Returns the merged record schema (built-in fields plus user-defined types and fields).

### `GET /api/version`

Returns the `id`, `hash` and `updatedAt` of the latest transaction. Use the hash to [send a transaction again safely](#send-a-transaction-again-safely).

### `GET /api/config` / `GET /api/config/:ref`

List config records (types, fields, …) or fetch one by key, uid, or id.

### `GET /api/records`

Query records. Reserved query params: `limit`, `after`, `before`, `orderBy` (comma-separated). Any other query param is treated as a filter.

```bash
curl 'http://127.0.0.1:4000/api/records?type=Task&status=active&limit=20'
```

### `POST /api/records/search`

Query records with the full query format: `filters` with operators, `includes`, `orderBy` and `pagination`. Relation values are UIDs, as they are stored.

```bash
curl -X POST http://127.0.0.1:4000/api/records/search \
  -H 'Content-Type: application/json' \
  -d '{"filters":{"type":{"op":"in","value":["Task","Project"]},"$text":"login"},"pagination":{"limit":20}}'
```

### `GET /api/records/:ref`

Fetch a record by key, uid, or id. Relation values are formatted as keys so the UI can render them as links.

### `POST /api/transactions`

Apply a transaction. Body matches the standard `TransactionInput` shape (`records` and/or `configs` arrays). The author is taken from workspace config.

```bash
curl -X POST http://127.0.0.1:4000/api/transactions \
  -H 'Content-Type: application/json' \
  -d '{"records":[{"type":"Task","key":"dark-mode","title":"Add dark mode","status":"active"}]}'
```

For an `object` field such as `properties`, send the complete JSON object because the update replaces the field. Send `null` to clear the field.

A value can have attributes, such as `"labels": ["title", ["rating", {"comment": "From Max"}]]`. To change only the attributes, send `["patch", "rating", {"comment": "Checked"}]`. The Field Attribute concept describes the syntax.

Returns the transaction result with changesets and HTTP `201`.

`warnings` lists the problems that occurred after the transaction was saved, for example a Markdown file that could not be written. It is empty when there are none. Do not send the transaction again because of a warning: the change is already saved.

```json
{
  "id": 42,
  "records": { "...": {} },
  "warnings": [
    {
      "subscriber": "journal",
      "error": {
        "key": "journal-sync-failed",
        "message": "The transaction log does not match the database",
        "suggestion": "Run 'binder journal repair' to sync the log from the database."
      }
    }
  ]
}
```

When a value is not valid, nothing is saved. The response has HTTP `400` and lists the `errors`. `index` is the position of the record in the request:

```json
{
  "error": "failed creating changeset",
  "key": "changeset-input-process-failed",
  "errors": [
    { "index": 0, "namespace": "record", "field": "status", "message": "..." }
  ]
}
```

Send several values of a field as an array. For a `document` field with `allowMultiple`, text is refused because no delimiter separates the documents.

#### Send a transaction again safely

When a response is lost, the client does not know if the transaction was saved. To make a second attempt safe, add two fields to the body:
- `previous` — the `hash` from `GET /api/version`, read immediately before the first attempt.
- `createdAt` — the current time as an ISO timestamp. It identifies your transaction.

```json
{
  "previous": "<hash>",
  "createdAt": "2026-12-28T10:00:00.000Z",
  "records": [{ "type": "Task", "title": "Add dark mode" }]
}
```

The server saves the transaction only when `previous` is still the latest hash. Otherwise it saves nothing and returns HTTP `409` with the key `version-mismatch`. `transaction` is the one that was saved directly after `previous`. It is absent when there is none.

If the response is lost, send the same body again:
- `201` — the first attempt was not saved. This one is.
- `409`, and `transaction.createdAt` is yours — the first attempt was saved.
- `409` with another transaction — your transaction was not saved.

When your transaction was not saved, read the hash again and send the transaction with the new `previous`. Any transaction in the workspace changes the hash, also one that changes other records.

If the first attempt was saved and then undone, a second attempt saves it again.

### `GET /api/transactions/:ref`

Fetch a saved transaction by id or hash. For links, use the hash, because an id can be used again after an undo.

### Stages

A stage is one named transaction that is prepared but not saved to the workspace. Use it to collect changes in several requests, show them to a user, and save them together. The HTTP API, the `--stage` option of the CLI and the MCP tools use the same stages.

- `GET /api/stages` — list the stages with their hash, author, message and number of changes.
- `GET /api/stages/:name` — read the staged transaction. `hash` identifies this content of the stage. `base` has the workspace values that it replaces, by record UID.
- `PATCH /api/stages/:name` — add changes. Creates the stage if it does not exist, and returns the staged transaction with its new `hash`.
- `/api/stages/:name/schema`, `/config`, `/config/:ref`, `/records`, `/records/search` and `/records/:ref` — read the workspace as it would be after the stage is applied. Each route works like the one without `/stages/:name`.
- `POST /api/stages/:name/validate` — check that the stage can be applied. Returns the transaction with its changesets.
- `POST /api/stages/:name/apply` — save the stage as one transaction and remove the stage. The body has the `hash` of the stage that was reviewed. Returns HTTP `201` and the same body as `POST /api/transactions`.
- `DELETE /api/stages/:name` — remove the stage without saving it. Returns HTTP `204`. You cannot restore the stage.

The built-in record browser lists the stages in its sidebar. Open one to review, edit, apply or discard it.

The body of `PATCH` has the same shape as `POST /api/transactions`. The first request sets the author, or takes it from the workspace config. Later requests keep the author and message unless they give new ones. An empty message removes the stored one.

```bash
curl -X PATCH http://127.0.0.1:4000/api/stages/travel \
  -H 'Content-Type: application/json' \
  -d '{"message":"Plan the trip","records":[{"type":"Task","key":"holiday","title":"Plan holiday"}]}'
curl http://127.0.0.1:4000/api/stages/travel   # has the hash
curl -X POST http://127.0.0.1:4000/api/stages/travel/apply \
  -H 'Content-Type: application/json' \
  -d '{"hash":"<hash>"}'
```

To take the changes of a record or of a config record, such as a field, out of the stage, send its UID or key in `unstage`:

```bash
curl -X PATCH http://127.0.0.1:4000/api/stages/travel \
  -H 'Content-Type: application/json' \
  -d '{"unstage":["holiday"]}'
```

This removes a staged change, a new record or a delete, before the other changes of the request are added. Links that a staged delete would remove also stay. `unstage` also works when the record is no longer in the workspace. Such a stage cannot be applied or edited until you do this.

When other clients can change the same stage, send the `hash` that you read also with the other writes: as `hash` in the body of `PATCH`, and as `DELETE /api/stages/:name?hash=<hash>`. The server then refuses the write when the stage changed. `PATCH` with a `hash` never creates a stage, so a late edit does not bring back a stage that was applied or discarded.

A `PATCH` that sends a field again accepts the current workspace value of that field and settles its conflict. To never settle a value that you have not read, also send `previous`, the `hash` from `GET /api/version`. Read it before the workspace values.

A request that fails leaves the stage and the workspace unchanged:
- `400` — a value or the stage name is not valid. `errors` lists the invalid values. With the key `stage-edit-unsupported`, apply the stage first, then make the edit. With the key `stage-change-ambiguous`, a record and a config record in the stage have the same key, so send the UID in `unstage`.
- `404` — the stage (`stage-not-found`) or the record (`entity-not-found`) does not exist, or the stage has no changes of a record in `unstage` (`stage-change-not-found`).
- `409` with the key `stage-changed` — the stage changed after the hash was read. Read the stage and review it again.
- `409` with the key `version-mismatch` — the workspace has a newer transaction than `previous`. Read the workspace values again, then send the edit with the new `previous`.
- `409` with the key `stage-conflict` — the workspace changed fields that the stage also changes. `errors` names each field. Send the value to keep with `PATCH`, then apply again.
- `409` with the key `stage-empty` — the stage has no changes to apply.

When you show a stage for review, read it before its records or its validated transaction, and send that `hash` with `apply`. The server then never saves changes that arrived after the review started. If the response to `apply` is lost, send it again with the same `hash`. With HTTP `201`, the stage is saved now. With `stage-not-found`, the first attempt saved the stage, or someone else applied or discarded it.

## Serving static files

Resolution order for the static directory:
1. `--static <dir>` flag (or `http.static` in config) — your assets.
2. `.binder/web/` if it exists — zero-config convention.
3. The built-in record browser — fallback default.

Unmatched routes fall back to `index.html` so client-side routing works in single-page apps.

`--no-static` turns static serving off entirely. Useful when binder is purely an API backend.

Static files are mounted last, after binder's `/api/*` routes and any `server.ts` routes, so they cannot shadow the API.

## Extending with `server.ts`

Drop a `server.ts` (or `server.mjs` / `server.js`) **inside your static directory** and `binder http` picks it up automatically:
- With `--static ./web`, `server.ts` lives at `./web/server.ts`.
- Without flags, `server.ts` lives at `.binder/web/server.ts`.
- The built-in record browser dir is binder-owned and never scanned, so when no static dir is configured there is no extension point.

`server.ts` is **not** served as a static asset. Requests for `/server.ts`, `/server.mjs`, and `/server.js` always return `404`, so source files in the static dir aren't exposed.

The module default-exports a factory that returns a [Hono](https://hono.dev) app:

```ts
import { Hono } from "hono";
import type { ServerModule } from "@binder.do/cli";

const mod: ServerModule = ({ kg, config }) => {
  const app = new Hono();

  app.get("/api/stats", async (c) => {
    const r = await kg.search({ filters: { type: "Task" } });
    return c.json({ tasks: r.data?.items.length ?? 0 });
  });

  app.post("/webhooks/issue", async (c) => {
    const body = await c.req.json<{ title: string }>();
    await kg.update({
      author: config.author,
      records: [{ type: "Task", title: body.title, status: "pending" }],
    });
    return c.json({ ok: true });
  });

  return app;
};

export default mod;
```

The factory receives `{ kg, log, config, fs }`:
- `kg` — the [`KnowledgeGraph`](../concepts/repository.md) (search, fetch, update, …)
- `log` — structured logger
- `config` — workspace config (paths, author, …)
- `fs` — filesystem abstraction

### Mount order and collisions

Routes are registered in this order: binder's `/api/*` → user routes from `server.ts` → static files. Hono matches first-registered, so **binder always wins on path collisions** with built-in API routes. A warning is logged at startup listing any shadowed paths.

User code is otherwise free to use any path, including unused subpaths under `/api/` (e.g. `/api/stats`, `/api/webhooks/...`).

### TypeScript

Node 22+ strips TypeScript types natively, so `.ts` files load without a build step. Plain `.js` and `.mjs` work too.

For type checks in an editor, install `@binder.do/cli` and `hono` version 5 next to your module. The types of other Hono versions do not match.

See the [Hono documentation](https://hono.dev) for routing, middleware, validation, and response helpers.

## Limits

- **No authentication by default.** Bind to `127.0.0.1` (the default). `--auth` does not encrypt traffic, so do not expose the server to the network without a reverse proxy that handles TLS and auth.
- **No writes from other websites.** Form and plain text writes with a foreign `Origin` get HTTP `403`, also on `server.ts` routes. Browsers block cross-origin JSON writes, because the server does not approve their CORS preflight. Requests without `Origin`, such as `curl` or webhooks, are not affected.
- **No CORS by default.** If you need it, add Hono's `cors` middleware in `server.ts`.
- **No streaming responses yet.** Endpoints buffer full results.
- API surface may change before 1.0.
