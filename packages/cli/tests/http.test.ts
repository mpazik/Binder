import { type ChildProcess } from "node:child_process";
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import type { EntityRef, Transaction } from "@binder/repo";
import { isErr, ok, throwIfError } from "@binder/utils";
// The package name resolves to the build, which these tests do not need.
import {
  createHttpDataSource,
  type TransactInput,
} from "../../react/src/index.ts";
import {
  binderDir,
  setupWorkspace,
  spawnBinder,
  teardownWorkspace,
} from "./setup.ts";
import { stopServer, waitForServer } from "./http-helpers.ts";
const PORT = 17_007;
const BASE = `http://127.0.0.1:${PORT}`;

const post = (path: string, body: unknown) =>
  fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

describe("HTTP server", () => {
  let dir: string;
  let server: ChildProcess;

  beforeAll(async () => {
    dir = await setupWorkspace();
    server = spawnBinder("http", { cwd: dir, args: ["--port", String(PORT)] });
    await waitForServer(server, BASE);
  }, 30_000);

  afterAll(async () => {
    await stopServer(server);
    await teardownWorkspace(dir);
  });

  describe("GET /api/config", () => {
    it("returns config items including seeded types", async () => {
      const res = await fetch(`${BASE}/api/config`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        items: { type: string; key: string }[];
      };
      expect(body.items.length).toBeGreaterThan(0);
      const keys = body.items.map((i) => i.key);
      expect(keys).toContain("Task");
      expect(keys).toContain("Project");
    });
  });

  describe("GET /api/config/:ref", () => {
    it("returns a single config record by key", async () => {
      const res = await fetch(`${BASE}/api/config/Task`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.key).toBe("Task");
    });

    it("returns 404 for unknown ref", async () => {
      const res = await fetch(`${BASE}/api/config/nonexistent-xyz`);
      expect(res.status).toBe(404);
    });
  });

  describe("GET /api/records", () => {
    it("returns all records when no filters given", async () => {
      const res = await fetch(`${BASE}/api/records`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        items: unknown[];
        pagination: unknown;
      };
      expect(body.items.length).toBeGreaterThan(0);
      expect(body.pagination).toBeDefined();
    });

    it("filters by type", async () => {
      const res = await fetch(`${BASE}/api/records?type=Task`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { items: { type: string }[] };
      expect(body.items.length).toBeGreaterThan(0);
      for (const item of body.items) expect(item.type).toBe("Task");
    });

    it("respects limit", async () => {
      const res = await fetch(`${BASE}/api/records?limit=1`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { items: unknown[] };
      expect(body.items.length).toBe(1);
    });

    it("combines multiple filters", async () => {
      const res = await fetch(`${BASE}/api/records?type=Task&status=pending`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        items: { type: string; status: string }[];
      };
      for (const item of body.items) {
        expect(item.type).toBe("Task");
        expect(item.status).toBe("pending");
      }
    });
  });

  describe("GET /api/records/:ref", () => {
    it("returns a single record by key", async () => {
      const list = await fetch(`${BASE}/api/records?type=Task&limit=1`).then(
        (r) => r.json() as Promise<{ items: { key: string; title: string }[] }>,
      );
      const { key, title } = list.items[0]!;

      const res = await fetch(`${BASE}/api/records/${key}`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { key: string; title: string };
      expect(body.key).toBe(key);
      expect(body.title).toBe(title);
    });

    it("returns 404 for unknown ref", async () => {
      const res = await fetch(`${BASE}/api/records/no-such-record-xyz`);
      expect(res.status).toBe(404);
    });
  });

  describe("POST /api/transactions", () => {
    it("creates a record and returns the transaction", async () => {
      const res = await post("/api/transactions", {
        records: [
          { type: "Task", key: "http-created", title: "Created via HTTP" },
        ],
      });
      expect(res.status).toBe(201);
      const tx = (await res.json()) as {
        id: number;
        records: Record<string, unknown>;
        warnings: unknown[];
      };
      expect(tx.id).toBeGreaterThan(0);
      expect(tx.warnings).toEqual([]);
      expect(Object.keys(tx.records).length).toBe(1);
    });

    it("persists the record — readable via GET", async () => {
      const res = await fetch(`${BASE}/api/records/http-created`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { title: string };
      expect(body.title).toBe("Created via HTTP");
    });

    it("updates an existing record", async () => {
      await post("/api/transactions", {
        records: [{ key: "http-created", title: "Updated via HTTP" }],
      });
      const res = await fetch(`${BASE}/api/records/http-created`);
      const body = (await res.json()) as { title: string };
      expect(body.title).toBe("Updated via HTTP");
    });

    it("transaction that cannot be written to the log is saved and returned with a warning", async () => {
      const logFile = join(dir, binderDir, "data", "transactions.jsonl");
      await chmod(logFile, 0o444);
      const res = await post("/api/transactions", {
        records: [{ type: "Task", key: "not-in-log", title: "Not in the log" }],
      });
      await chmod(logFile, 0o644);

      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({
        warnings: [
          { subscriber: "journal", error: { key: "journal-sync-failed" } },
        ],
      });
      const record = await fetch(`${BASE}/api/records/not-in-log`);
      expect(record.status).toBe(200);
    });

    it("returns 400 for invalid body", async () => {
      const res = await post("/api/transactions", "not an object");
      expect(res.status).toBe(400);
    });

    it("unknown option is rejected with the name of its field", async () => {
      const res = await post("/api/transactions", {
        records: [{ key: "http-created", status: "unknown" }],
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({
        key: "changeset-input-process-failed",
        errors: [{ index: 0, field: "status" }],
      });
    });
  });

  describe("POST /api/transactions with previous", () => {
    type Saved = { id: number; hash: string; createdAt: string };

    const getVersion = async () =>
      (await (await fetch(`${BASE}/api/version`)).json()) as Saved;

    const createUntitled = (previous: string, createdAt: string) =>
      post("/api/transactions", {
        previous,
        createdAt,
        records: [{ type: "Task", title: "Saved once" }],
      });

    it("transaction sent again after it was saved is refused and the saved one is returned", async () => {
      const { hash } = await getVersion();
      const createdAt = "2026-01-02T03:04:05.678Z";
      const first = await createUntitled(hash, createdAt);
      expect(first.status).toBe(201);
      const saved = (await first.json()) as Saved;

      const second = await createUntitled(hash, createdAt);

      expect(second.status).toBe(409);
      expect(await second.json()).toMatchObject({
        key: "version-mismatch",
        transaction: { hash: saved.hash, createdAt },
      });
      expect((await getVersion()).hash).toBe(saved.hash);
    });

    it("second of two simultaneous transactions based on the same version is refused", async () => {
      const { hash, id } = await getVersion();
      const responses = await Promise.all([
        createUntitled(hash, "2026-01-02T03:04:06.000Z"),
        createUntitled(hash, "2026-01-02T03:04:07.000Z"),
      ]);
      expect(responses.map(({ status }) => status).sort()).toEqual([201, 409]);
      expect((await getVersion()).id).toBe(id + 1);
    });

    it("hash that is not in the history is rejected without a transaction", async () => {
      const res = await createUntitled("unknown", "2026-01-02T03:04:08.000Z");
      expect(res.status).toBe(409);
      expect(await res.json()).not.toHaveProperty("transaction");
    });
  });

  describe("GET /api/transactions/:ref", () => {
    const read = async (ref: string | number) => {
      const res = await fetch(`${BASE}/api/transactions/${ref}`);
      return { status: res.status, body: await res.json() };
    };
    const commit = async (body: object) => {
      const res = await post("/api/transactions", body);
      expect(res.status).toBe(201);
      const { warnings, ...transaction } = (await res.json()) as {
        id: number;
        hash: string;
        records: object;
        configs: object;
        warnings: unknown[];
      };
      expect(warnings).toEqual([]);
      return transaction;
    };
    const checkNotFound = async (ref: string) =>
      expect(await read(ref)).toEqual({
        status: 404,
        body: {
          error: `Transaction not found: ${decodeURIComponent(ref)}`,
          key: "transaction-not-found",
        },
      });

    it("transaction is read by id and hash as it was saved, also after a later one", async () => {
      const created = await commit({
        records: [
          {
            type: "Task",
            uid: "_readTxTask",
            key: "read-tx",
            title: "First title",
          },
        ],
      });
      const changed = await commit({
        message: "Rename and add a field",
        tags: ["review"],
        records: [{ key: "read-tx", title: "Second title" }],
        configs: [
          {
            type: "Field",
            key: "readTxNote",
            name: "Note",
            dataType: "plaintext",
          },
        ],
      });
      const later = await commit({
        records: [{ key: "read-tx", title: "Third title" }],
      });

      expect(changed).toMatchObject({
        id: created.id + 1,
        previous: created.hash,
        message: "Rename and add a field",
        tags: ["review"],
      });
      expect(changed.records).toEqual({
        _readTxTask: { title: ["set", "Second title", "First title"] },
      });
      expect(changed.configs).toEqual({
        readTxNote: expect.objectContaining({
          key: "readTxNote",
          name: "Note",
          dataType: "plaintext",
        }),
      });
      expect(later.id).toBe(changed.id + 1);
      expect(await read(changed.id)).toEqual({ status: 200, body: changed });
      expect(await read(changed.hash)).toEqual({ status: 200, body: changed });
      expect(await read(created.hash)).toEqual({ status: 200, body: created });
    });

    it("read by an id that no saved transaction has is refused as not found", () =>
      checkNotFound("999999"));

    it("read by a hash that no saved transaction has is refused as not found", () =>
      checkNotFound(
        new Bun.CryptoHasher("sha256").update("not saved").digest("base64url"),
      ));

    it("read by malformed text instead of an id or hash is refused as not found", () =>
      checkNotFound("-1%20or%2F.."));
  });

  describe("writes from web pages", () => {
    const FOREIGN_ORIGIN = "https://other-site.example";

    const postTask = (key: string, headers: Record<string, string>) =>
      fetch(`${BASE}/api/transactions`, {
        method: "POST",
        headers,
        body: JSON.stringify({ records: [{ type: "Task", key, title: key }] }),
      });

    const recordStatus = async (key: string) =>
      (await fetch(`${BASE}/api/records/${key}`)).status;

    it("write from a foreign or opaque origin without a preflight is rejected and not saved", async () => {
      for (const Origin of [FOREIGN_ORIGIN, "null"]) {
        for (const type of [
          "text/plain",
          "application/x-www-form-urlencoded",
        ]) {
          const res = await postTask("foreign-write", {
            Origin,
            "Content-Type": type,
          });
          expect(res.status).toBe(403);
        }
      }
      expect(await recordStatus("foreign-write")).toBe(404);
    });

    it("preflight for a JSON write from a foreign origin is not approved", async () => {
      const res = await fetch(`${BASE}/api/transactions`, {
        method: "OPTIONS",
        headers: {
          Origin: FOREIGN_ORIGIN,
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "content-type",
        },
      });
      expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
    });

    it("write from the origin of the server is accepted", async () => {
      const res = await postTask("same-origin-write", {
        Origin: BASE,
        "Content-Type": "text/plain",
      });
      expect(res.status).toBe(201);
    });

    it("write without an origin is accepted, as curl sends it", async () => {
      const res = await postTask("curl-write", {
        "Content-Type": "application/x-www-form-urlencoded",
      });
      expect(res.status).toBe(201);
    });
  });

  describe("POST /api/records/search", () => {
    it("query with an unknown filter operator is rejected", async () => {
      const res = await post("/api/records/search", {
        filters: { type: { op: "unknown", value: "Task" } },
      });
      expect(res.status).toBe(400);
    });
  });

  describe("data source of @binder.do/react", () => {
    const source = createHttpDataSource(BASE);
    const fetchByKey = async (key: string) =>
      throwIfError(await source.fetchEntity(key as EntityRef));

    it("record schema contains a type defined in the workspace", async () => {
      const schema = throwIfError(await source.getRecordSchema());
      expect(Object.keys(schema.types)).toContain("Task");
    });

    it("text search limited to two record types finds a matching task", async () => {
      const { items } = throwIfError(
        await source.search({
          filters: {
            type: { op: "in", value: ["Task", "Project"] },
            $text: "authentication",
          },
        }),
      );
      expect(items.map(({ key }) => key)).toContain("task-implement-user-auth");
    });

    it("task fetched by key or UID links to its project by UID", async () => {
      const task = await fetchByKey("task-implement-auth");
      const project = await fetchByKey("project-binder-system");
      expect({
        link: task.project,
        byUid: throwIfError(await source.fetchEntity(task.uid as EntityRef)),
      }).toEqual({ link: project.uid, byUid: task });
    });

    it("record that does not exist is not found", async () => {
      const result = await source.fetchEntity("no-such-record" as EntityRef);
      expect(isErr(result) && result.error.key).toBe("entity-not-found");
    });

    const createInput = async (
      records: TransactInput["records"],
    ): Promise<TransactInput> => ({
      previous: throwIfError(await source.getVersion()),
      createdAt: new Date().toISOString() as TransactInput["createdAt"],
      records,
    });

    it("new record can be fetched after its transaction", async () => {
      const input = await createInput([
        { type: "Task", key: "from-react", title: "From React" },
      ]);
      expect(await source.transact(input)).toEqual(ok({ warnings: [] }));
      expect((await fetchByKey("from-react")).title).toBe("From React");
    });

    it("saved transaction can be fetched by its id and by its hash", async () => {
      const res = await post("/api/transactions", {
        records: [{ type: "Task", title: "Fetched as a transaction" }],
      });
      const { warnings: _, ...saved } = (await res.json()) as Transaction & {
        warnings: unknown[];
      };
      expect(await source.fetchTransaction(saved.id)).toEqual(ok(saved));
      expect(await source.fetchTransaction(saved.hash)).toEqual(ok(saved));
    });

    it("fetch of a transaction with an unknown hash fails as not found", async () => {
      const unknown = await source.fetchTransaction(
        "unknown" as Transaction["hash"],
      );
      expect(isErr(unknown) && unknown.error.key).toBe("transaction-not-found");
    });

    it("transaction with one invalid record is rejected with its position and field", async () => {
      const input = await createInput([
        { key: "from-react", title: "Changed" },
        { key: "http-created", status: "unknown" },
      ]);
      const result = await source.transact(input);
      expect(isErr(result) && result.error.data).toMatchObject({
        errors: [{ index: 1, field: "status" }],
      });
    });

    it("saved transaction whose answer was cut is refused when it is sent again", async () => {
      const proxy = Bun.serve({
        port: 0,
        fetch: async (request) => {
          const { pathname } = new URL(request.url);
          const answer = await fetch(`${BASE}${pathname}`, {
            method: request.method,
            headers: { "Content-Type": "application/json" },
            body: await request.text(),
          });
          return new Response((await answer.text()).slice(0, 20), {
            status: answer.status,
          });
        },
      });
      const input = await createInput([{ type: "Task", title: "Cut answer" }]);
      const cut = await createHttpDataSource(
        `http://127.0.0.1:${proxy.port}`,
      ).transact(input);
      await proxy.stop(true);
      const again = await source.transact(input);
      expect([
        isErr(cut) && cut.error.key,
        isErr(again) && again.error,
      ]).toMatchObject([
        "transaction-unconfirmed",
        {
          key: "version-mismatch",
          data: { transaction: { createdAt: input.createdAt } },
        },
      ]);
    });

    it("request to a server that is not running fails as unreachable", async () => {
      const offline = createHttpDataSource("http://127.0.0.1:1");
      const result = await offline.getRecordSchema();
      expect(isErr(result) && result.error.key).toBe("http-unreachable");
    });
  });

  describe("GET / (built-in record browser)", () => {
    it("serves the index.html", async () => {
      const res = await fetch(`${BASE}/`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
      const html = await res.text();
      expect(html).toContain("<title>Binder</title>");
      expect(html).toContain('src="/app.js"');
    });

    it("script of the record browser includes the transaction editor", async () => {
      const res = await fetch(`${BASE}/app.js`);
      expect(res.headers.get("content-type")).toContain("javascript");
      expect(await res.text()).toContain("transaction-record");
    });
  });
});
