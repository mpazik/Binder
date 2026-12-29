import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  createRunHelpers,
  run,
  setupWorkspace,
  teardownWorkspace,
} from "./setup.ts";

describe("stages", () => {
  let dir: string;
  const { check, checkError } = createRunHelpers(() => dir);

  beforeAll(async () => {
    dir = await setupWorkspace();
  });

  afterAll(async () => {
    await teardownWorkspace(dir);
  });

  const readJson = async (args: string[]) => {
    const result = await run([...args, "--format", "json"], { cwd: dir });
    expect(result.exitCode).toBe(0);
    return JSON.parse(result.stdout);
  };

  const countTransactions = async () =>
    (await readJson(["tx", "log", "--limit", "100"])).length;

  it("stage built by several commands is refused while the workspace has a newer value, then becomes one commit that undo reverts", async () => {
    const travel = ["--stage", "travel"];
    const changedKey = "task-implement-auth";
    const deletedKey = "task-create-api";
    const original = await readJson(["read", changedKey]);
    const importFile = join(dir, "packing.yaml");
    await writeFile(
      importFile,
      "- records:\n    - { type: Task, key: packing, title: Pack }\n",
    );
    const start = await countTransactions();

    await check(["create", "Task", "holiday", "title=Plan", ...travel], {
      stdout: (output) => expect(output).toBe("holiday\n"),
      stderr: "Stage travel",
    });
    await check(["update", "holiday", "status=active", ...travel]);
    await check(["update", changedKey, "title=Mine", ...travel]);
    await check(["tx", "import", importFile, ...travel]);
    await check(["delete", deletedKey, ...travel]);
    await checkError(["update", "holiday", "status=missing", ...travel], {
      stderr: "Invalid option value",
    });

    expect(await readJson(["read", "holiday", ...travel])).toMatchObject({
      title: "Plan",
      status: "active",
    });
    await checkError(["read", deletedKey, ...travel], { stderr: "not found" });
    await checkError(["read", "holiday"], { stderr: "not found" });
    await check(["read", deletedKey]);
    expect(await readJson(["read", changedKey])).toEqual(original);
    const { hash } = await readJson(["stage", "show", "travel"]);
    expect(await readJson(["stage", "list"])).toEqual([
      { name: "travel", hash, author: "test", records: 4, configs: 0 },
    ]);
    await check(["stage", "show", "travel"], {
      stdout: [
        hash,
        "holiday (Task) created",
        "packing (Task) created",
        `"${original.title}" → "Mine"`,
      ],
    });
    await check(["stage", "validate", "travel"]);
    expect(await countTransactions()).toBe(start);

    await check(["update", changedKey, "title=Theirs"]);
    const conflict = `${changedKey}: the workspace now has "Theirs", the stage has "Mine"`;
    await checkError(["stage", "validate", "travel"], { stderr: conflict });
    await checkError(["stage", "apply", "travel"], { stderr: conflict });
    expect(await countTransactions()).toBe(start + 1);
    await check(["update", changedKey, "title=Mine", ...travel]);

    await checkError(["stage", "apply", "travel", "--hash", hash], {
      stderr: "Stage 'travel' changed",
    });
    expect(await countTransactions()).toBe(start + 1);
    const reviewed = await readJson(["stage", "show", "travel"]);
    await check(["stage", "apply", "travel", "--hash", reviewed.hash]);
    expect(await countTransactions()).toBe(start + 2);
    expect(await readJson(["read", "holiday"])).toMatchObject({
      title: "Plan",
      status: "active",
    });
    expect(await readJson(["read", changedKey])).toMatchObject({
      title: "Mine",
    });
    await check(["read", "packing"]);
    await checkError(["read", deletedKey], { stderr: "not found" });
    expect(await readJson(["stage", "list"])).toEqual([]);
    await check(["journal", "verify"]);

    await check(["undo"]);
    await checkError(["read", "holiday"], { stderr: "not found" });
    await checkError(["read", "packing"], { stderr: "not found" });
    await check(["read", deletedKey]);
    expect(await readJson(["read", changedKey])).toMatchObject({
      title: "Theirs",
    });

    await check(["update", changedKey, "title=Unused", "--stage", "unused"]);
    await checkError(["stage", "discard", "unused"], { stderr: "--yes" });
    await check(["stage", "discard", "unused", "--yes"]);
    await checkError(["stage", "apply", "unused"], {
      stderr: "Stage 'unused' does not exist",
    });
    expect(await readJson(["read", changedKey])).toMatchObject({
      title: "Theirs",
    });
  }, 60_000);

  it("keeps every edit when separate processes edit one stage", async () => {
    const keys = ["one", "two", "three", "four"];
    const results = await Promise.all(
      keys.map((key) =>
        run(["create", "Task", key, `title=${key}`, "--stage", "shared"], {
          cwd: dir,
        }),
      ),
    );
    expect(results.map(({ exitCode }) => exitCode)).toEqual([0, 0, 0, 0]);

    const { records } = await readJson(["stage", "show", "shared"]);
    expect(records.map(({ key }: { key: string }) => key).sort()).toEqual(
      [...keys].sort(),
    );
  });

  it("search in one of two stages finds records by the values of that stage only", async () => {
    const searchKeys = async (...args: string[]) =>
      (await readJson(["search", "type=Task", ...args])).items.map(
        ({ key }: { key: string }) => key,
      );
    const inStage = ["--stage", "found"];
    const changedKey = "task-implement-auth";
    const deletedKey = "task-create-api";
    const before = await searchKeys();
    expect(before).toContain(deletedKey);
    await check(["create", "Task", "new-task", "title=Quokka", ...inStage]);
    await check(["update", changedKey, "title=Quokka", ...inStage]);
    await check(["delete", deletedKey, ...inStage]);
    await check([
      "create",
      "Task",
      "other-task",
      "title=Quokka",
      "--stage",
      "other",
    ]);

    expect((await searchKeys("Quokka", ...inStage)).sort()).toEqual([
      "new-task",
      changedKey,
    ]);
    expect(await searchKeys(...inStage)).not.toContain(deletedKey);
    expect(await searchKeys("Quokka")).toEqual([]);
    expect(await searchKeys()).toEqual(before);
  });

  it("field added in a stage is in the schema of that stage only", async () => {
    const inStage = ["--stage", "fields"];
    await check([
      "create",
      "Field",
      "budget",
      "dataType=integer",
      "-n",
      "config",
      ...inStage,
    ]);

    const staged = await readJson(["schema", ...inStage]);
    expect(staged.fields).toHaveProperty("budget");
    const workspace = await readJson(["schema"]);
    expect(workspace.fields).not.toHaveProperty("budget");
  });

  it("unstage and discard refuse a stage that changed, and unstage keeps the other changes", async () => {
    const inStage = ["--stage", "partial"];
    await check(["create", "Task", "kept", "title=Kept", ...inStage]);
    const { hash: oldHash } = await readJson(["stage", "show", "partial"]);
    await check(["delete", "task-create-api", ...inStage]);
    await check([
      "create",
      "Field",
      "cost",
      "dataType=integer",
      "-n",
      "config",
      ...inStage,
    ]);
    const unstage = ["stage", "unstage", "partial", "task-create-api", "cost"];
    const changed = { stderr: "Stage 'partial' changed" };
    await checkError([...unstage, "--hash", oldHash], changed);
    await checkError(
      ["stage", "discard", "partial", "--yes", "--hash", oldHash],
      changed,
    );

    const { hash } = await readJson(["stage", "show", "partial"]);
    await check([...unstage, "--hash", hash], {
      stderr: "Removed the changes of task-create-api, cost",
    });
    const { records, configs } = await readJson(["stage", "show", "partial"]);
    expect(records.map(({ key }: { key: string }) => key)).toEqual(["kept"]);
    expect(configs).toBeUndefined();
    await checkError(unstage, {
      stderr: "has no changes of 'task-create-api'",
    });
    await checkError(["stage", "unstage", "partial"], {
      stderr: "Not enough non-option arguments",
    });
  }, 30_000);

  it("search or schema of a stage that does not exist is refused", async () => {
    for (const command of ["search", "schema"])
      await checkError([command, "--stage", "missing"], {
        stderr: "Stage 'missing' does not exist",
      });
  });

  it("refuses --dry-run together with --stage", () =>
    checkError(["tx", "import", "missing.yaml", "-d", "--stage", "travel"], {
      stderr: "Cannot combine --stage with --dry-run",
    }));
});
