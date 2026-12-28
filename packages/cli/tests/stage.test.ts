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
    expect(await readJson(["stage", "list"])).toEqual([
      { name: "travel", author: "test", records: 4, configs: 0 },
    ]);
    await check(["stage", "show", "travel"], {
      stdout: [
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

    await check(["stage", "apply", "travel"]);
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

  it("refuses --dry-run together with --stage", () =>
    checkError(["tx", "import", "missing.yaml", "-d", "--stage", "travel"], {
      stderr: "Cannot combine --stage with --dry-run",
    }));
});
