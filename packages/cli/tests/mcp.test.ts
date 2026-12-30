import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  createJsonRpcRequest,
  isOk,
  tryCatch,
  type JsonRpcResponse,
} from "@binder/utils";
import {
  run,
  setupWorkspace,
  teardownWorkspace,
  spawnBinder,
} from "./setup.ts";

const PROTOCOL_VERSION = "2025-03-26";

const createMcpClient = (cwd: string) => {
  let nextId = 1;
  const pending = new Map<number, { resolve: (v: JsonRpcResponse) => void }>();

  const child = spawnBinder("mcp", { cwd });
  const rl = createInterface({ input: child.stdout! });

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const parsed = tryCatch(() => JSON.parse(trimmed) as JsonRpcResponse);
    if (!isOk(parsed)) return;
    const msg = parsed.data;
    if ("id" in msg && msg.id != null && pending.has(msg.id as number)) {
      pending.get(msg.id as number)!.resolve(msg);
      pending.delete(msg.id as number);
    }
  });

  const send = (method: string, params?: unknown): Promise<JsonRpcResponse> => {
    const id = nextId++;
    const request = createJsonRpcRequest(method, params, id);
    return new Promise((resolve) => {
      pending.set(id, { resolve });
      child.stdin!.write(JSON.stringify(request) + "\n");
    });
  };

  const initialize = () =>
    send("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "test-client", version: "0.1.0" },
    });

  const shutdown = () => {
    child.stdin!.end();
    child.kill();
  };

  return { send, initialize, shutdown, process: child };
};

describe("MCP", () => {
  let dir: string;
  let client: ReturnType<typeof createMcpClient>;

  beforeAll(async () => {
    dir = await setupWorkspace({ docs: true });
    client = createMcpClient(dir);
    await client.initialize();
  }, 15_000);

  afterAll(async () => {
    client.shutdown();
    await teardownWorkspace(dir);
  });

  describe("initialize", () => {
    it("returns server info and capabilities", async () => {
      const res = await client.send("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "test", version: "0.0.1" },
      });
      expect(res).not.toHaveProperty("error");
      const result = (res as any).result;
      expect(result.protocolVersion).toBe(PROTOCOL_VERSION);
      expect(result.serverInfo.name).toBe("Binder");
      expect(result.capabilities.tools).toBeDefined();
    });
  });

  describe("tools/list", () => {
    it("returns available tools", async () => {
      const res = await client.send("tools/list");
      expect(res).not.toHaveProperty("error");
      const result = (res as any).result as { tools: { name: string }[] };
      const names = result.tools.map((t) => t.name);
      expect(names).toContain("schema");
      expect(names).toContain("search");
      expect(names).toContain("transact");
      expect(names).toContain("read_transaction");
      expect(names).toContain("stage");
    });
  });

  describe("schema tool", () => {
    it("returns types and fields", async () => {
      const res = await client.send("tools/call", {
        name: "schema",
        arguments: {},
      });
      expect(res).not.toHaveProperty("error");
      const result = (res as any).result as {
        content: { type: string; text: string }[];
      };
      const text = result.content[0]!.text;
      expect(text).toContain("Task");
      expect(text).toContain("Project");
    });
  });

  describe("search tool", () => {
    it("with type filter returns matching records", async () => {
      const res = await client.send("tools/call", {
        name: "search",
        arguments: { filters: { type: "Task" } },
      });
      expect(res).not.toHaveProperty("error");
      const result = (res as any).result as {
        structuredContent: { items: any[] };
      };
      expect(result.structuredContent.items.length).toBeGreaterThan(0);
      for (const item of result.structuredContent.items) {
        expect(item.type).toBe("Task");
      }
    });

    it("with field filter narrows results", async () => {
      const res = await client.send("tools/call", {
        name: "search",
        arguments: { filters: { type: "Task", status: "pending" } },
      });
      expect(res).not.toHaveProperty("error");
      const result = (res as any).result as {
        structuredContent: { items: any[] };
      };
      for (const item of result.structuredContent.items) {
        expect(item.status).toBe("pending");
      }
    });

    it("with limit caps results", async () => {
      const res = await client.send("tools/call", {
        name: "search",
        arguments: { filters: { type: "Task" }, limit: 1 },
      });
      expect(res).not.toHaveProperty("error");
      const result = (res as any).result as {
        structuredContent: { items: any[] };
      };
      expect(result.structuredContent.items).toEqual([
        expect.objectContaining({ type: "Task" }),
      ]);
    });
  });

  describe("transact tool", () => {
    it("creates a new record", async () => {
      const res = await client.send("tools/call", {
        name: "transact",
        arguments: {
          records: [
            {
              type: "Task",
              key: "task-mcp-created",
              title: "Created via MCP",
              status: "pending",
            },
          ],
        },
      });
      expect(res).not.toHaveProperty("error");
      const result = (res as any).result as {
        content: { text: string }[];
        structuredContent: { warnings: unknown[] };
      };
      expect(result.content[0]!.text).toContain("1 record(s)");
      expect(result.structuredContent.warnings).toEqual([]);

      const search = await client.send("tools/call", {
        name: "search",
        arguments: { filters: { key: "task-mcp-created" } },
      });
      const searchResult = (search as any).result as {
        structuredContent: { items: any[] };
      };
      expect(searchResult.structuredContent.items).toEqual([
        expect.objectContaining({ title: "Created via MCP" }),
      ]);
    });

    it("updates an existing record", async () => {
      const res = await client.send("tools/call", {
        name: "transact",
        arguments: {
          records: [{ key: "task-mcp-created", title: "Updated via MCP" }],
        },
      });
      expect(res).not.toHaveProperty("error");

      const search = await client.send("tools/call", {
        name: "search",
        arguments: { filters: { key: "task-mcp-created" } },
      });
      const result = (search as any).result as {
        structuredContent: { items: any[] };
      };
      expect(result.structuredContent.items[0].title).toBe("Updated via MCP");
    });

    it("linked owner gets a role and loses it again", async () => {
      const transact = async (record: Record<string, unknown>) => {
        const response = await client.send("tools/call", {
          name: "transact",
          arguments: { records: [{ key: "task-implement-auth", ...record }] },
        });
        expect(response).not.toHaveProperty("error");
      };
      const findOwners = async () => {
        const response = await client.send("tools/call", {
          name: "search",
          arguments: { filters: { owners: "project-binder-system" } },
        });
        return (response as any).result.structuredContent.items.flatMap(
          ({ owners }: { owners: unknown[] }) => owners,
        );
      };

      await transact({ owners: [["project-binder-system", { role: "lead" }]] });
      expect((await findOwners()).flatMap(Object.values)).toEqual([
        { role: "lead" },
      ]);
      await transact({
        owners: ["patch", "project-binder-system", { role: null }],
      });
      expect(await findOwners()).toEqual(["project-binder-system"]);
    });

    it("reports a file kept with changes not in the database", async () => {
      const docPath = "tasks-yaml/task-create-api.yaml";
      const fullPath = join(dir, "docs", docPath);
      const original = await readFile(fullPath, "utf-8");
      const edited = original.replace("status: active", "status: pending");
      await writeFile(fullPath, edited);

      const res = await client.send("tools/call", {
        name: "transact",
        arguments: {
          records: [{ key: "task-create-api", priority: "high" }],
        },
      });
      expect(res).not.toHaveProperty("error");
      const result = (res as any).result as {
        content: { text: string }[];
        structuredContent: { warnings: unknown[] };
      };
      expect(result.structuredContent.warnings).toEqual([
        {
          subscriber: "docs",
          error: expect.objectContaining({
            key: "docs-diverged",
            data: { paths: [docPath] },
          }),
        },
      ]);
      expect(result.content[0]!.text).toContain(
        `Kept 1 file(s) with changes that are not in the database:\n  ${docPath}`,
      );
      expect(result.content[0]!.text).toContain(
        "The transaction is committed. Do not submit it again.",
      );
      expect(await readFile(fullPath, "utf-8")).toBe(edited);
    });
  });

  describe("read_transaction tool", () => {
    const call = async (name: string, args: object) =>
      (await client.send("tools/call", { name, arguments: args })) as any;
    const read = async (ref: string | number) =>
      (await call("read_transaction", { ref })).result.structuredContent;

    it("committed transaction is read by id and hash with its changes", async () => {
      const committed = await call("transact", {
        records: [{ type: "Task", uid: "_mcpReadTx1", title: "Read by MCP" }],
      });
      const { warnings: _, ...transaction } =
        committed.result.structuredContent;

      expect(transaction.records).toEqual({
        _mcpReadTx1: expect.objectContaining({ title: "Read by MCP" }),
      });
      expect(await read(transaction.id)).toEqual(transaction);
      expect(await read(String(transaction.id))).toEqual(transaction);
      expect(await read(transaction.hash)).toEqual(transaction);
    });

    it("unknown hash is refused with the key of the error", async () => {
      const res = await call("read_transaction", { ref: "unknown" });
      expect(res.error.message).toContain(
        "transaction-not-found: Transaction not found: unknown",
      );
    });
  });

  describe("stages", () => {
    const taskKey = "task-create-api";

    const call = async (name: string, args: object) => {
      const res = (await client.send("tools/call", {
        name,
        arguments: args,
      })) as any;
      expect(res).not.toHaveProperty("error");
      return {
        text: res.result.content[0].text as string,
        data: res.result.structuredContent,
      };
    };
    const checkRefused = async (
      name: string,
      args: object,
      messages: string[],
    ) => {
      const res = (await client.send("tools/call", {
        name,
        arguments: args,
      })) as any;
      for (const message of messages)
        expect(res.error?.message).toContain(message);
    };
    const findTitles = async (key: string, stage?: string) => {
      const { data } = await call("search", { filters: { key }, stage });
      return data.items.map(({ title }: { title: string }) => title);
    };
    const countTransactions = async () => {
      const { stdout } = await run(
        ["tx", "log", "--limit", "100", "--format", "json"],
        { cwd: dir },
      );
      return JSON.parse(stdout).length;
    };

    it("stage built by several calls does not change the workspace until it is applied as one transaction", async () => {
      const stage = "travel";
      const start = await countTransactions();
      await call("transact", {
        stage,
        configs: [
          { type: "Field", key: "budget", name: "Budget", dataType: "integer" },
        ],
      });
      const staged = await call("transact", {
        stage,
        records: [{ type: "Task", key: "holiday", title: "Holiday" }],
      });
      expect(staged.text).toContain("Nothing is committed");
      expect([
        await findTitles("holiday", stage),
        await findTitles("holiday"),
        (await call("schema", { stage })).text.includes("budget"),
        (await call("schema", {})).text.includes("budget"),
        await countTransactions(),
      ]).toEqual([["Holiday"], [], true, false, start]);

      const { hash } = staged.data;
      expect((await call("stage", { action: "list" })).data.stages).toEqual([
        { name: stage, hash, author: "test", records: 1, configs: 1 },
      ]);
      const shown = await call("stage", { action: "show", name: stage });
      expect(shown.data).toMatchObject({ hash, records: [{ key: "holiday" }] });
      expect(shown.text).toContain(`hash: ${hash}`);
      await call("stage", { action: "validate", name: stage });

      const applied = await call("stage", {
        action: "apply",
        name: stage,
        hash,
      });
      expect(applied.text).toContain("1 record(s), 1 config(s) affected");
      expect([await findTitles("holiday"), await countTransactions()]).toEqual([
        ["Holiday"],
        start + 1,
      ]);
      await checkRefused("search", { stage }, ["stage-not-found"]);
      await checkRefused("schema", { stage }, ["stage-not-found"]);
    });

    it("message of a direct commit and of an applied stage is in the transaction log", async () => {
      const stage = "described";
      await call("transact", {
        message: "Direct change",
        records: [{ key: taskKey, priority: "low" }],
      });
      await call("transact", {
        stage,
        message: "Staged change",
        records: [{ key: taskKey, priority: "medium" }],
      });
      const { hash } = (
        await call("transact", {
          stage,
          records: [{ key: taskKey, title: "Described" }],
        })
      ).data;
      await call("stage", { action: "apply", name: stage, hash });

      const { stdout } = await run(
        ["tx", "log", "--limit", "2", "--format", "json"],
        { cwd: dir },
      );
      const messages = JSON.parse(stdout).map(
        ({ message }: { message?: string }) => message,
      );
      expect(messages.sort()).toEqual(["Direct change", "Staged change"]);
    });

    it("apply and discard of a version that has changed are refused", async () => {
      const stage = "reviewed";
      const edit = (title: string) =>
        call("transact", { stage, records: [{ key: taskKey, title }] });
      const { hash } = (await edit("First")).data;
      const current = (await edit("Second")).data.hash;
      const start = await countTransactions();

      for (const action of ["apply", "discard"]) {
        await checkRefused("stage", { action, name: stage, hash }, [
          "stage-changed",
        ]);
        await checkRefused("stage", { action, name: stage }, [
          "needs the hash",
        ]);
      }
      expect(await findTitles(taskKey, stage)).toEqual(["Second"]);
      await call("stage", { action: "discard", name: stage, hash: current });
      expect([
        (await call("stage", { action: "list" })).data.stages,
        await countTransactions(),
      ]).toEqual([[], start]);
    });

    it("stage with a title that the workspace also changed is refused, and is applied after that record is taken out", async () => {
      const stage = "clash";
      await call("transact", {
        stage,
        records: [
          { key: taskKey, title: "Mine" },
          { type: "Task", key: "other", title: "Other" },
        ],
      });
      await call("transact", { records: [{ key: taskKey, title: "Theirs" }] });
      const { hash } = (await call("stage", { action: "show", name: stage }))
        .data;
      await checkRefused("stage", { action: "apply", name: stage, hash }, [
        "stage-conflict",
        `record title: ${taskKey}: the workspace now has "Theirs"`,
      ]);

      await checkRefused("transact", { unstage: [taskKey] }, [
        "Name the stage",
      ]);
      const reduced = await call("transact", { stage, unstage: [taskKey] });
      await call("stage", {
        action: "apply",
        name: stage,
        hash: reduced.data.hash,
      });
      expect([await findTitles(taskKey), await findTitles("other")]).toEqual([
        ["Theirs"],
        ["Other"],
      ]);
    });
  });

  describe("error handling", () => {
    it("unknown method returns error", async () => {
      const res = await client.send("bogus/method");
      expect(res).toHaveProperty("error");
      expect((res as any).error.message).toContain("not found");
    });

    it("unknown tool name returns error", async () => {
      const res = await client.send("tools/call", {
        name: "nonexistent-tool",
        arguments: {},
      });
      expect(res).toHaveProperty("error");
      expect((res as any).error.message).toContain("not found");
    });

    it("reports a missing workspace on stderr only", async () => {
      const outsideDir = await mkdtemp(join(tmpdir(), "binder-no-workspace-"));
      const result = await run(["mcp"], { cwd: outsideDir });
      await rm(outsideDir, { recursive: true, force: true });

      expect(result).toMatchObject({
        exitCode: 1,
        stdout: "",
        // "error:" prefix: the UI line, not the log line that dev mode echoes.
        stderr: expect.stringContaining("error: Not in a binder workspace"),
      });
    });
  });
});
