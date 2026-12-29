import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { binderDir, run, setupWorkspace, teardownWorkspace } from "./setup.ts";

// The script runner selects the same runtime as workspace initialization.
const workspaceEntry = process.env.BINDER_CLI
  ? "@binder.do/cli/workspace"
  : new URL("../src/workspace.ts", import.meta.url).href;

const executeWorkspaceScript = async (dir: string, source: string) => {
  const scripts = join(dir, binderDir, "scripts");
  await mkdir(scripts, { recursive: true });
  await writeFile(
    join(scripts, "workspace-test.ts"),
    `
import { openWorkspace, isErr } from ${JSON.stringify(workspaceEntry)};
${source}
`,
  );
  return run(["run", "workspace-test"], { cwd: dir });
};

const runWorkspaceScript = async (dir: string, source: string) => {
  const result = await executeWorkspaceScript(dir, source);
  expect(result.stderr).toBe("");
  expect(result.exitCode).toBe(0);
  return result.stdout;
};

describe("openWorkspace", () => {
  let dir: string;

  beforeAll(async () => {
    dir = await setupWorkspace({ docs: true });
  });

  afterAll(async () => {
    await teardownWorkspace(dir);
  });

  it("stamps transaction provenance with clientId, renders docs, and close() is idempotent", async () => {
    const stdout = await runWorkspaceScript(
      dir,
      `
const result = await openWorkspace({ clientId: "my-test-script" });
if (isErr(result)) throw new Error(JSON.stringify(result.error));
const { kg, config, close } = result.data;
try {
  const tx = await kg.update({
    author: "test",
    records: [{ key: "ws-open-test-1", type: "Task", title: "Workspace open test" }],
  });
  if (isErr(tx)) throw new Error(JSON.stringify(tx.error));
  console.log(JSON.stringify(config.paths));
} finally {
  await close();
  await close();
}
`,
    );
    const paths = JSON.parse(stdout.trim());
    expect(paths.root).toBeTruthy();
    const txLog = await readFile(
      join(paths.data, "transactions.jsonl"),
      "utf-8",
    );
    const lines = txLog.trim().split("\n");
    expect(JSON.parse(lines[lines.length - 1]!).source).toBe("my-test-script");
    const docContent = await readFile(
      join(paths.docs, "tasks", "ws-open-test-1.md"),
      "utf-8",
    );
    expect(docContent).toContain("Workspace open test");
    await expect(
      readFile(join(paths.binder, "logs", "my-test-script.log"), "utf-8"),
    ).resolves.toBeString();
  });

  it("rejected change is not committed, and a change with an unsynced file and a read-only log is committed with warnings", async () => {
    const docFile = join(dir, "docs", "tasks-yaml", "task-create-api.yaml");
    const edited = (await readFile(docFile, "utf-8")).replace(
      "status: active",
      "status: pending",
    );
    await writeFile(docFile, edited);
    const logFile = join(dir, binderDir, "data", "transactions.jsonl");
    await chmod(logFile, 0o444);

    const stdout = await runWorkspaceScript(
      dir,
      `
const result = await openWorkspace({ clientId: "warning-script" });
if (isErr(result)) throw new Error(JSON.stringify(result.error));
const { update, kg, close } = result.data;
const version = async () => (await kg.version()).data.id;
const start = await version();
const rejected = await update({
  author: "test",
  records: [{ type: "Missing", title: "Rejected" }],
});
const afterRejected = await version();
const committed = await update({
  author: "test",
  records: [{ key: "task-create-api", priority: "high" }],
});
if (isErr(committed)) throw new Error(JSON.stringify(committed.error));
console.log(JSON.stringify({
  rejected: isErr(rejected),
  commitsAfterRejected: afterRejected - start,
  commitsAfterUpdate: (await version()) - start,
  returnedCurrentTransaction: committed.data.transaction.id === (await version()),
  warnings: committed.data.warnings.map((w) => [w.subscriber, w.error.key]),
}));
await close();
`,
    );
    await chmod(logFile, 0o644);

    expect(JSON.parse(stdout.trim())).toEqual({
      rejected: true,
      commitsAfterRejected: 0,
      commitsAfterUpdate: 1,
      returnedCurrentTransaction: true,
      warnings: [
        ["journal", "journal-sync-failed"],
        ["docs", "docs-diverged"],
      ],
    });
    expect(await readFile(docFile, "utf-8")).toBe(edited);
  });

  it("stage edited by a script is applied as one transaction with the client as source", async () => {
    const stdout = await runWorkspaceScript(
      dir,
      `
const result = await openWorkspace({ clientId: "stage-script" });
if (isErr(result)) throw new Error(JSON.stringify(result.error));
const { stages, kg, close } = result.data;
const version = async () => (await kg.version()).data.id;
const start = await version();
await stages.edit("script", [{ records: [{ key: "staged-task", type: "Task", title: "Draft" }] }]);
await stages.edit("script", [{ records: [{ $ref: "staged-task", title: "Final" }] }]);
const commitsAfterEdits = (await version()) - start;
const applied = await stages.apply("script");
if (isErr(applied)) throw new Error(JSON.stringify(applied.error));
console.log(JSON.stringify({
  commitsAfterEdits,
  commitsAfterApply: (await version()) - start,
  source: applied.data.transaction.source,
  title: (await kg.fetchEntity("staged-task")).data.title,
}));
await close();
`,
    );

    expect(JSON.parse(stdout.trim())).toEqual({
      commitsAfterEdits: 0,
      commitsAfterApply: 1,
      source: "stage-script",
      title: "Final",
    });
  });

  it("opens root when BINDER_WORKSPACE and the process cwd select another workspace", async () => {
    const other = await mkdtemp(join(tmpdir(), "binder-e2e-other-"));
    const init = await run(
      ["init", "--blueprint", "none", "--author", "test", "-q"],
      { cwd: other },
    );
    expect(init.exitCode).toBe(0);

    const stdout = await runWorkspaceScript(
      dir,
      `
const result = await openWorkspace({ root: ${JSON.stringify(other)}, clientId: "exact-root" });
if (isErr(result)) throw new Error(JSON.stringify(result.error));
console.log(JSON.stringify({
  selectedByEnv: process.env.BINDER_WORKSPACE,
  processCwd: process.cwd(),
  opened: result.data.config.paths.root,
}));
await result.data.close();
`,
    );
    await teardownWorkspace(other);

    const scriptWorkspace = await realpath(dir);
    expect(JSON.parse(stdout.trim())).toEqual({
      selectedByEnv: scriptWorkspace,
      processCwd: scriptWorkspace,
      opened: other,
    });
  });

  it("fails without opening the ancestor or creating files when root is a directory inside a workspace", async () => {
    const nested = join(dir, "nested-root");
    await mkdir(nested);
    const stdout = await runWorkspaceScript(
      dir,
      `
const result = await openWorkspace({ root: ${JSON.stringify(nested)} });
console.log(isErr(result) ? result.error.key : "opened");
`,
    );
    expect(stdout.trim()).toBe("workspace-not-found");
    expect(await readdir(nested)).toEqual([]);
  });

  it("BINDER_WORKSPACE naming a directory without a workspace is refused and leaves the directory empty", async () => {
    const nested = join(dir, "nested-env");
    await mkdir(nested);
    const stdout = await runWorkspaceScript(
      dir,
      `
process.env.BINDER_WORKSPACE = ${JSON.stringify(nested)};
const result = await openWorkspace();
console.log(isErr(result) ? result.error.key : "opened");
`,
    );
    expect(stdout.trim()).toBe("workspace-not-found");
    expect(await readdir(nested)).toEqual([]);
  });

  it("workspace path that is missing, empty, relative, or given together with a start directory is refused", async () => {
    const stdout = await runWorkspaceScript(
      dir,
      `
const root = process.env.BINDER_WORKSPACE;
const open = async (options) => {
  const result = await openWorkspace(options);
  if (isErr(result)) return result.error.key;
  await result.data.close();
  return "opened";
};
console.log(JSON.stringify({
  undefined: await open({ root: undefined }),
  empty: await open({ root: "" }),
  relative: await open({ root: "." }),
  withCwd: await open({ root, cwd: root }),
}));
`,
    );
    expect(JSON.parse(stdout.trim())).toEqual({
      undefined: "invalid-workspace-root",
      empty: "invalid-workspace-root",
      relative: "invalid-workspace-root",
      withCwd: "invalid-workspace-root",
    });
  });

  it("program that crashes with an open workspace stops with an error", async () => {
    const { exitCode, stdout, stderr } = await executeWorkspaceScript(
      dir,
      `
const result = await openWorkspace({ clientId: "crash-script" });
if (isErr(result)) throw new Error(JSON.stringify(result.error));
setTimeout(() => { throw new Error("host failure"); }, 0);
setTimeout(() => console.log("still running"), 100);
`,
    );
    expect({ exitCode, stdout }).toEqual({ exitCode: 1, stdout: "" });
    expect(stderr).toContain("host failure");
  });

  it("fails when clientId is not kebab-case", async () => {
    const stdout = await runWorkspaceScript(
      dir,
      `
const result = await openWorkspace({ clientId: "../../etc/passwd" });
if (!isErr(result)) {
  await result.data.close();
  throw new Error("Expected invalid client ID to fail");
}
console.log(result.error.key);
`,
    );
    expect(stdout.trim()).toBe("invalid-client-id");
  });
});
