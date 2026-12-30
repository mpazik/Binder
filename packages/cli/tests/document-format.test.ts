import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { createRunHelpers, run, teardownWorkspace } from "./setup.ts";

describe("project blueprint", () => {
  let dir: string;
  const { check, checkError } = createRunHelpers(() => dir);

  const readContent = async (): Promise<unknown> => {
    const args = ["read", "build-auth", "--format", "json"];
    const result = await run(args, { cwd: dir });
    return JSON.parse(result.stdout).content;
  };

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "binder-e2e-"));
    const options = ["--author", "test", "--docs-path", "docs", "-q"];
    await check(["init", "--blueprint", "project", ...options]);
  }, 30_000);

  afterAll(async () => {
    await teardownWorkspace(dir);
  });

  it("Task body keeps its horizontal rules when its file is edited", async () => {
    const path = join(dir, "docs/tasks/Build authentication flow.md");
    await check(["update", "build-auth", "content=# Plan\n\n---\n\nNone."]);

    const markdown = await readFile(path, "utf-8");
    expect(markdown).toEndWith("\n---\n\n# Plan\n\n---\n\nNone.\n");

    await writeFile(path, markdown.replace("None.", "One.\n\n---\n\nEnd."));
    await check(["docs", "sync"]);
    expect(await readContent()).toBe("# Plan\n\n---\n\nOne.\n\n---\n\nEnd.");
  });

  it("view with text after the Task body is saved with a warning and reported by lint", async () => {
    const viewContent = "viewContent=# {title}\n\n{content}\n\nEnd";
    await check(["update", "task-view", viewContent, "-n", "config", "-q"], {
      stderr: ["could not update all files", "task-view", "{content}"],
    });
    await checkError(["docs", "lint"], {
      stdout: ["task-view", "{content}", "format-position-incompatible"],
    });
  });
});
