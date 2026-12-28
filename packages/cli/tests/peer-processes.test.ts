import { type ChildProcess } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { stringify } from "yaml";
import { waitFor } from "@binder/utils/tests";
import { stopServer, waitForServer } from "./http-helpers.ts";
import { createLspClient, type LspClient } from "./lsp-client.ts";
import {
  run,
  setupWorkspace,
  spawnBinder,
  teardownWorkspace,
} from "./setup.ts";

const PORT = 17_010;
const BASE = `http://127.0.0.1:${PORT}`;
const TASK_KEY = "task-implement-user-auth";

describe("long-lived processes with a CLI peer", () => {
  let dir: string;
  let server: ChildProcess;
  let client: LspClient;

  const importTransaction = async (input: Record<string, unknown>) => {
    const file = join(dir, "peer-transaction.yaml");
    await writeFile(file, stringify([{ author: "peer", ...input }]));
    const result = await run(["tx", "import", file, "-q"], { cwd: dir });
    expect(result).toMatchObject({ exitCode: 0 });
  };

  const readTask = async (): Promise<Record<string, unknown>> => {
    const result = await run(["read", TASK_KEY, "--format", "json"], {
      cwd: dir,
    });
    return JSON.parse(result.stdout);
  };

  beforeAll(async () => {
    dir = await setupWorkspace({ docs: true });
    await importTransaction({
      configs: [
        {
          key: "summary",
          type: "Field",
          name: "Summary",
          dataType: "plaintext",
        },
        {
          key: "peer-view",
          type: "View",
          name: "Peer view",
          viewFormat: "document",
          viewContent: "# {title}\n\n## {summary}\n",
        },
        {
          key: "nav-peer",
          type: "Navigation",
          path: "peer/{key}",
          where: { type: "Task" },
          view: "peer-view",
        },
      ],
    });
    await importTransaction({
      records: [{ $ref: TASK_KEY, title: "Task title", summary: "Summary" }],
    });
    server = spawnBinder("http", { cwd: dir, args: ["--port", String(PORT)] });
    client = createLspClient(spawnBinder("lsp"));
    await waitForServer(server, BASE);
    await client.initialize(dir);
  }, 30_000);

  afterAll(async () => {
    await client.shutdown();
    await stopServer(server);
    await teardownWorkspace(dir);
  });

  it("HTTP server refuses a filter on an unknown field, then accepts it and lists the field once the CLI adds it", async () => {
    const before = await fetch(`${BASE}/api/records?peerNote=x`);
    expect(before.ok).toBe(false);

    await importTransaction({
      configs: [
        {
          key: "peerNote",
          type: "Field",
          name: "Peer note",
          dataType: "plaintext",
        },
      ],
    });

    const schema = await fetch(`${BASE}/api/schema`).then((r) => r.json());
    expect(schema).toMatchObject({
      fields: { peerNote: { name: "Peer note" } },
    });
    const after = await fetch(`${BASE}/api/records?peerNote=x`);
    expect(await after.json()).toMatchObject({ items: [] });
  });

  it("LSP save reads the file with the view that the CLI changed", async () => {
    const path = join(dir, "docs", "peer", `${TASK_KEY}.md`);
    const uri = pathToFileURL(path).toString();
    const before = await readTask();
    client.openDocument(uri, await readFile(path, "utf-8"));
    // Fill the server's caches before the peer commits.
    await client.diagnostics(uri);

    // Both layouts can parse the file, so a stale view would swap the fields.
    await importTransaction({
      configs: [
        { $ref: "peer-view", viewContent: "# {summary}\n\n## {title}\n" },
      ],
    });
    expect(await readFile(path, "utf-8")).toBe("# Summary\n\n## Task title\n");

    const edited = "# Summary\n\n## Saved title\n";
    await writeFile(path, edited);
    client.openDocument(uri, edited);
    client.saveDocument(uri);

    await waitFor(async () => {
      expect(await readTask()).toEqual({ ...before, title: "Saved title" });
    });
    expect(await readFile(path, "utf-8")).toBe(edited);
  }, 15_000);
});
