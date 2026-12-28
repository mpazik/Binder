import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { parse, stringify } from "yaml";
import {
  mockProjectKey,
  mockProjectRecord,
  mockProjectType,
  mockProjectTypeKey,
  mockTask1Key,
  mockTask1Record,
  mockTask2Key,
  mockTaskTypeKey,
} from "@binder/repo/mocks";
import {
  binderDir,
  createRunHelpers,
  run,
  setupWorkspace,
  teardownWorkspace,
} from "./setup.ts";

describe("Doc Sync", () => {
  let dir: string;
  const { check, checkError } = createRunHelpers(() => dir);

  beforeAll(async () => {
    dir = await setupWorkspace({ docs: true });
  });

  afterAll(async () => {
    await teardownWorkspace(dir);
  });

  const readDoc = (relPath: string) =>
    readFile(join(dir, "docs", relPath), "utf-8");

  const writeDoc = async (relPath: string, content: string) => {
    const fullPath = join(dir, "docs", relPath);
    await mkdir(join(fullPath, ".."), { recursive: true });
    await writeFile(fullPath, content);
  };

  const removeDoc = (relPath: string) =>
    rm(join(dir, "docs", relPath), { force: true });

  const docExists = (relPath: string) =>
    Bun.file(join(dir, "docs", relPath)).exists();

  describe("render", () => {
    it("creates files for seeded entities", async () => {
      await check(["docs", "render"]);
      expect(await docExists("tasks/task-implement-user-auth.md")).toBe(true);
      expect(await docExists("tasks/task-implement-auth.md")).toBe(true);
      expect(await docExists("tasks/task-create-api.md")).toBe(true);
      expect(await docExists("projects/project-binder-system.md")).toBe(true);
    });

    it("locate prints the file path on stdout with --quiet", async () => {
      const result = await run(["locate", mockTask1Key, "-q"], { cwd: dir });
      expect(result.exitCode).toBe(0);
      expect(result.stdout.trim()).toEndWith(`${mockTask1Key}.md`);
    });

    it("file content matches DB data", async () => {
      const content = await readDoc("tasks/task-implement-user-auth.md");
      expect(content).toContain("Implement user authentication");
      expect(content).toContain("task-implement-user-auth");
    });

    it("create via CLI auto-renders new file", async () => {
      await check([
        "create",
        "Task",
        "title=Auto-rendered task",
        "key=task-auto-rendered",
      ]);

      expect(await docExists("tasks/task-auto-rendered.md")).toBe(true);
      const content = await readDoc("tasks/task-auto-rendered.md");
      expect(content).toContain("Auto-rendered task");
    });
  });

  describe("sync", () => {
    it("edit file on disk and sync back updates DB", async () => {
      const original = await readDoc("tasks/task-implement-user-auth.md");
      const edited = original.replace(
        "Implement user authentication",
        "Updated via file edit",
      );
      await writeDoc("tasks/task-implement-user-auth.md", edited);

      await check(["docs", "sync"]);

      await check(
        ["read", "task-implement-user-auth", "--format", "json"],
        (stdout) => {
          expect(JSON.parse(stdout)).toMatchObject({
            title: "Updated via file edit",
          });
        },
      );
    });

    it("with explicit path detects changes", async () => {
      const original = await readDoc("tasks/task-implement-auth.md");
      const edited = original.replace(
        "Implement schema generator",
        "Edited via explicit path",
      );
      await writeDoc("tasks/task-implement-auth.md", edited);

      await check(
        ["docs", "sync", "docs/tasks/task-implement-auth.md"],
        "Synchronized",
      );

      await check(
        ["read", "task-implement-auth", "--format", "json"],
        (stdout) => {
          expect(JSON.parse(stdout)).toMatchObject({
            title: "Edited via explicit path",
          });
        },
      );
    });

    it("new file creates entity and re-renders", async () => {
      // Empty file -> entity created from where + path, file backfilled
      await writeDoc("teams/team-new.yaml", "");
      await check(["docs", "sync"]);
      await check(["read", "team-new", "--format", "json"], (stdout) => {
        expect(JSON.parse(stdout)).toMatchObject({
          type: "Team",
          key: "team-new",
        });
      });
      const rendered = await readDoc("teams/team-new.yaml");
      expect(rendered).toContain("key: team-new");

      // File with content -> entity created with extracted fields
      await writeDoc("tasks-yaml/task-from-file.yaml", "title: From File\n");
      await check(["docs", "sync"]);
      await check(["read", "task-from-file", "--format", "json"], (stdout) => {
        expect(JSON.parse(stdout)).toMatchObject({
          type: "Task",
          key: "task-from-file",
          title: "From File",
        });
      });

      // A number for a text field is read as text and syncs without a diff
      await writeDoc("tasks-yaml/task-number-title.yaml", "title: 2026\n");
      await check(["docs", "sync"]);
      await check(["read", "task-number-title", "--format", "json"], (stdout) =>
        expect(JSON.parse(stdout)).toMatchObject({ title: "2026" }),
      );
      await check(["docs", "sync"], "No changes");

      // Text keeps the written digits of a number-like value
      await writeDoc("tasks-yaml/task-zero-title.yaml", "title: 007\n");
      await check(["docs", "sync"]);
      await check(["read", "task-zero-title", "--format", "json"], (stdout) =>
        expect(JSON.parse(stdout)).toMatchObject({ title: "007" }),
      );
      await check(["docs", "sync"], "No changes");

      // Wrong data type -> rejected
      await writeDoc("tasks-yaml/task-bad.yaml", "title: [1, 2]\n");
      await checkError(["docs", "sync"], "Expected string");
      await removeDoc("tasks-yaml/task-bad.yaml");
    });
  });

  describe("render after failed sync", () => {
    it("render without --force warns about diverged files", async () => {
      // Use task-create-api which has status: active and hasn't been
      // modified by earlier tests
      await check(["docs", "render"]);

      const original = await readDoc("tasks-yaml/task-create-api.yaml");
      expect(original).toContain("status: active");

      const bad = original.replace("status: active", "status: INVALID_VALUE");
      await writeDoc("tasks-yaml/task-create-api.yaml", bad);

      const syncResult = await run(["docs", "sync"], { cwd: dir });
      expect(syncResult.exitCode).not.toBe(0);

      const afterFailedSync = await readDoc("tasks-yaml/task-create-api.yaml");
      expect(afterFailedSync).toContain("status: INVALID_VALUE");

      const renderResult = await run(["docs", "render"], { cwd: dir });
      expect(renderResult.exitCode).toBe(0);
      expect(renderResult.stderr).toContain(
        "Kept 1 file(s) with changes that are not in the database",
      );
      expect(renderResult.stderr).toContain("--force");

      const afterRender = await readDoc("tasks-yaml/task-create-api.yaml");
      expect(afterRender).toContain("status: INVALID_VALUE");
    });

    it("render --force overwrites diverged file and restores DB state", async () => {
      // File still has INVALID_VALUE from previous test
      expect(await readDoc("tasks-yaml/task-create-api.yaml")).toContain(
        "status: INVALID_VALUE",
      );

      const forceResult = await run(["docs", "render", "--force"], {
        cwd: dir,
      });
      expect(forceResult.exitCode).toBe(0);

      const afterForce = await readDoc("tasks-yaml/task-create-api.yaml");
      expect(afterForce).toContain("status: active");
      expect(afterForce).not.toContain("INVALID_VALUE");

      await check(
        ["docs", "sync", "tasks-yaml/task-create-api.yaml"],
        "No changes",
      );
    });

    it("render --force restores markdown file after manual corruption", async () => {
      await check(["docs", "render"]);

      const original = await readDoc("tasks/task-create-api.md");
      expect(original).toContain("Add relationship fields");

      await writeDoc("tasks/task-create-api.md", "completely wrong content");

      // Render (default verify mode) detects divergence
      const renderResult = await run(["docs", "render"], { cwd: dir });
      expect(renderResult.exitCode).toBe(0);
      expect(renderResult.stderr).toContain(
        "Kept 1 file(s) with changes that are not in the database",
      );

      const afterRender = await readDoc("tasks/task-create-api.md");
      expect(afterRender).toBe("completely wrong content");

      const forceResult = await run(["docs", "render", "--force"], {
        cwd: dir,
      });
      expect(forceResult.exitCode).toBe(0);

      const restored = await readDoc("tasks/task-create-api.md");
      expect(restored).toContain("Add relationship fields");

      await check(["docs", "sync", "tasks/task-create-api.md"], "No changes");
    });
  });

  describe("update when a file has changes not in the database", () => {
    const docPath = "tasks-yaml/task-create-api.yaml";

    const checkWarns = async (args: string[]) => {
      const result = await run([...args, "--format", "json"], { cwd: dir });
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({ author: "test" });
      expect(result.stderr).toContain(
        "Kept 1 file(s) with changes that are not in the database",
      );
      expect(result.stderr).toContain(docPath);
    };

    it("keeps the file and warns on stderr", async () => {
      const original = await readDoc(docPath);
      const edited = original.replace("status: active", "status: pending");
      await writeDoc(docPath, edited);

      await checkWarns(["update", "task-create-api", "priority=high"]);
      await checkWarns(["update", "task-create-api", "priority=low", "-q"]);
      expect(await readDoc(docPath)).toBe(edited);

      await check(["update", "task-create-api", "priority=medium"]);
      await check(["docs", "render", "--force"]);
      expect(await readDoc(docPath)).toBe(original);
    });
  });

  describe("lint", () => {
    it("clean docs produce no stdout", async () => {
      const result = await run(["docs", "lint", "--config"], { cwd: dir });
      expect(result.exitCode).toBe(0);
      expect(result.stdout.trim()).toBe("");
    });

    it("wrong data type and unknown field report errors", async () => {
      await writeDoc(
        "tasks-yaml/task-lint-errors.yaml",
        "title: [1, 2]\nfakeField: hello\n",
      );

      await checkError(["docs", "lint"], {
        stdout: ["task-lint-errors", "invalid-value", "invalid-field"],
        stderr: "Found 2 error",
      });

      await removeDoc("tasks-yaml/task-lint-errors.yaml");
    });

    it("malformed YAML frontmatter in doc file reports error", async () => {
      const docPath = "tasks/task-implement-user-auth.md";
      const original = await readDoc(docPath);

      await writeDoc(docPath, "---\nstatus: [[[broken\n---\n\nBody\n");
      await checkError(["docs", "lint"], {
        stdout: ["task-implement-user-auth.md", "yaml-syntax-error"],
        stderr: "Found",
      });

      await writeDoc(docPath, original);
    });
  });

  it("undo re-renders View entity files", async () => {
    await check([
      "update",
      "task-view",
      "--namespace",
      "config",
      "name=Renamed",
    ]);
    await check(["undo"], "Undone successfully");

    const content = await readFile(
      join(dir, binderDir, "views", "task-view.md"),
      "utf-8",
    );
    expect(content).toContain("Task view");
  });
});

describe("Doc Sync — relation projection creates entity with only constraint", () => {
  let dir: string;
  const { check } = createRunHelpers(() => dir);

  beforeAll(async () => {
    dir = await setupWorkspace({ docs: true });

    // `requires` is a standard field (relation, allowMultiple, no range).
    // Add it to Project with only: [Task] so the nav config can infer the type
    // for nested entities without explicitly specifying it in includes.
    const setup = stringify([
      {
        author: "test",
        configs: [
          {
            key: mockProjectTypeKey,
            fields: [
              ...mockProjectType.fields,
              ["requires", { only: [mockTaskTypeKey] }],
            ],
          },
          {
            key: "nav-project-reqs",
            type: "Navigation",
            path: "project-reqs/{key}",
            where: { type: mockProjectTypeKey },
            includes: {
              key: true,
              title: true,
              status: true,
              requires: { title: true, status: true },
            },
          },
        ],
        records: [{ key: mockProjectKey, requires: [mockTask1Key] }],
      },
    ]);
    const file = join(dir, "extra-setup.yaml");
    await writeFile(file, setup);
    await run(["tx", "import", file, "-q"], { cwd: dir });
  });

  afterAll(async () => {
    await teardownWorkspace(dir);
  });

  const readDoc = (relPath: string) =>
    readFile(join(dir, "docs", relPath), "utf-8");

  const writeDoc = async (relPath: string, content: string) => {
    const fullPath = join(dir, "docs", relPath);
    await mkdir(join(fullPath, ".."), { recursive: true });
    await writeFile(fullPath, content);
  };

  it("adding item to relation projection syncs and creates entity", async () => {
    const docPath = `project-reqs/${mockProjectKey}.yaml`;
    await check(["docs", "render"]);

    const original = await readDoc(docPath);
    expect(original).toContain(mockTask1Record.title);

    await writeDoc(
      docPath,
      stringify({
        key: mockProjectKey,
        title: mockProjectRecord.title,
        status: mockProjectRecord.status,
        requires: [
          { title: mockTask1Record.title, status: mockTask1Record.status },
          { title: "New task from doc", status: "pending" },
        ],
      }),
    );

    await check(["docs", "sync"], "Synchronized");

    await check(
      [
        "search",
        `type=${mockTaskTypeKey}`,
        "title=New task from doc",
        "--format",
        "json",
      ],
      (stdout) => {
        const result = JSON.parse(stdout);
        expect(result.items).toHaveLength(1);
        expect(result.items[0]).toMatchObject({
          type: mockTaskTypeKey,
          title: "New task from doc",
        });
      },
    );
  });
});

describe("Doc Sync — links to records without a key", () => {
  let dir: string;
  const { check } = createRunHelpers(() => dir);
  const projectUid = "_projNoKey0";
  const taskUid = "_taskNoKey0";

  beforeAll(async () => {
    dir = await setupWorkspace({ docs: true });
    const setup = stringify([
      {
        author: "test",
        configs: [
          {
            key: "nav-task-links",
            type: "Navigation",
            path: "task-links/{key}",
            where: { type: mockTaskTypeKey },
            includes: {
              key: true,
              title: true,
              project: true,
              relatedTo: true,
            },
          },
        ],
        records: [
          {
            uid: projectUid,
            type: mockProjectTypeKey,
            title: "No key project",
          },
          { uid: taskUid, type: mockTaskTypeKey, title: "No key task" },
        ],
      },
      {
        author: "test",
        records: [
          {
            key: mockTask1Key,
            project: projectUid,
            relatedTo: [taskUid, mockTask2Key],
          },
        ],
      },
    ]);
    const file = join(dir, "links-setup.yaml");
    await writeFile(file, setup);
    await check(["tx", "import", file, "-q"]);
    await check(["docs", "render"]);
  });

  afterAll(async () => {
    await teardownWorkspace(dir);
  });

  it("keeps the links when another field is edited", async () => {
    const path = join(dir, "docs", "task-links", `${mockTask1Key}.yaml`);
    const original = await readFile(path, "utf-8");
    expect(parse(original)).toMatchObject({
      project: projectUid,
      relatedTo: [taskUid, mockTask2Key],
    });

    await writeFile(
      path,
      original.replace(mockTask1Record.title, "Edited title"),
    );
    await check(["docs", "sync"], "Synchronized");

    for (const link of [`project=${projectUid}`, `relatedTo=${taskUid}`]) {
      const { stdout } = await run(["search", link, "--format", "json"], {
        cwd: dir,
      });
      expect(JSON.parse(stdout).items).toMatchObject([
        { key: mockTask1Key, title: "Edited title", project: projectUid },
      ]);
    }
  });
});

describe("Doc Sync — more links than the default search limit", () => {
  let dir: string;
  const { check } = createRunHelpers(() => dir);

  // Each priority has fewer tasks than the default search limit of 50, so that
  // one search returns all of them.
  const createTasks = (priority: string) =>
    Array.from({ length: 30 }, (_, index) => ({
      key: `task-${priority}-${String(index + 1).padStart(2, "0")}`,
      type: mockTaskTypeKey,
      title: `Linked ${priority} task ${index + 1}`,
      priority,
    }));
  const highTasks = createTasks("high");
  const lowTasks = createTasks("low");
  const linkedKeys = [...highTasks, ...lowTasks].map((task) => task.key);

  beforeAll(async () => {
    dir = await setupWorkspace({ docs: true });
    const setup = stringify([
      {
        author: "test",
        configs: [
          {
            key: "nav-task-links",
            type: "Navigation",
            path: "task-links/{key}",
            where: { type: mockTaskTypeKey },
            includes: { key: true, title: true, relatedTo: true },
          },
        ],
        records: [...highTasks, ...lowTasks],
      },
      {
        author: "test",
        records: [{ key: mockTask1Key, relatedTo: linkedKeys }],
      },
    ]);
    const file = join(dir, "many-links-setup.yaml");
    await writeFile(file, setup);
    await check(["tx", "import", file, "-q"]);
    await check(["docs", "render"]);
  });

  afterAll(async () => {
    await teardownWorkspace(dir);
  });

  const checkLinkedBack = (priority: string, expected: { key: string }[]) =>
    check(
      [
        "search",
        `relatedTo=${mockTask1Key}`,
        `priority=${priority}`,
        "--format",
        "json",
      ],
      {
        stdout: (stdout) =>
          expect(
            JSON.parse(stdout).items.map((item: { key: string }) => item.key),
          ).toEqual(expected.map((task) => task.key)),
      },
    );

  it("shows every link by key and keeps both sides after an edit", async () => {
    const path = join(dir, "docs", "task-links", `${mockTask1Key}.yaml`);
    const original = await readFile(path, "utf-8");
    expect(parse(original).relatedTo.toSorted()).toEqual(linkedKeys);

    await writeFile(
      path,
      original.replace(mockTask1Record.title, "Edited title"),
    );
    await check(["docs", "sync"], "Synchronized");

    await check(["read", mockTask1Key, "--format", "json"], {
      stdout: (stdout) => {
        const { title, relatedTo } = JSON.parse(stdout);
        expect({ title, relatedTo: relatedTo.toSorted() }).toEqual({
          title: "Edited title",
          relatedTo: linkedKeys,
        });
      },
    });
    await checkLinkedBack("high", highTasks);
    await checkLinkedBack("low", lowTasks);
    await check(["docs", "sync"], "No changes");
  });
});

describe("Doc Sync — sync never destroys content missing from the database", () => {
  let dir: string;
  const { check } = createRunHelpers(() => dir);

  beforeAll(async () => {
    dir = await setupWorkspace({ docs: true });
    await check(["docs", "render"]);
  });

  afterAll(async () => {
    await teardownWorkspace(dir);
  });

  const docPath = (relPath: string) => join(dir, "docs", relPath);
  const readDoc = (relPath: string) => readFile(docPath(relPath), "utf-8");
  const writeDoc = async (relPath: string, content: string) => {
    await mkdir(join(docPath(relPath), ".."), { recursive: true });
    await writeFile(docPath(relPath), content);
  };
  const removeDoc = (relPath: string) => rm(docPath(relPath), { force: true });
  const recordExists = async (key: string) =>
    (await run(["read", key], { cwd: dir })).exitCode === 0;

  const checkNewFileRejected = async (relPath: string, content: string) => {
    await writeDoc(relPath, content);
    const result = await run(["docs", "sync"], { cwd: dir });
    const after = await readDoc(relPath);
    // Remove before asserting, so a failure does not break later syncs.
    await removeDoc(relPath);

    expect(result.exitCode).not.toBe(0);
    // Dev mode also echoes log lines to stderr, and they contain the path.
    const errorLine = result.stderr
      .split("\n")
      .find((line) => /^error: /i.test(line) && !line.includes("See log"));
    expect(errorLine).toContain(relPath);
    expect(after).toBe(content);
  };

  it("rejects a new markdown file that does not match the view", async () => {
    await checkNewFileRejected(
      "teams-md/team-notes.md",
      "IMPORTANT freeform notes that do not follow the view\n",
    );
    expect(await recordExists("team-notes")).toBe(false);
  });

  it("rejects a new yaml file that does not parse", async () => {
    await checkNewFileRejected(
      "teams/team-broken.yaml",
      "key: team-broken\nmembers: [unclosed\n",
    );
    expect(await recordExists("team-broken")).toBe(false);
  });

  it("creates a record from an empty markdown file", async () => {
    await writeDoc("teams-md/team-empty-md.md", "");
    await check(["docs", "sync"]);
    expect(await recordExists("team-empty-md")).toBe(true);
    expect(await readDoc("teams/team-empty-md.yaml")).toContain(
      "key: team-empty-md",
    );
  });

  it("keeps an untracked draft when another process creates its record", async () => {
    const draft = "IMPORTANT draft that was never synced\n";
    await writeDoc("teams-md/draft-team.md", draft);

    await check(["create", "Team", "key=draft-team"]);
    expect(await readDoc("teams-md/draft-team.md")).toBe(draft);
    await removeDoc("teams-md/draft-team.md");
  });

  it("keeps an unsynced edit when another process updates the record", async () => {
    const path = "tasks-yaml/task-implement-auth.yaml";
    const edited = (await readDoc(path)).replace(
      /title: .+/,
      "title: IMPORTANT unsynced title",
    );
    await writeDoc(path, edited);

    await check(["update", "task-implement-auth", "priority=high"]);
    expect(await readDoc(path)).toBe(edited);

    await check(["docs", "sync"]);
    await check(["read", "task-implement-auth", "--format", "json"], (stdout) =>
      expect(JSON.parse(stdout)).toMatchObject({
        title: "IMPORTANT unsynced title",
      }),
    );
    await check(["docs", "sync"], "No changes");
  });

  it("keeps an unsynced edit when another process moves the file", async () => {
    const oldPath = "tasks-yaml/task-create-api.yaml";
    const edited = (await readDoc(oldPath)).replace(
      /title: .+/,
      "title: IMPORTANT unsynced title",
    );
    await writeDoc(oldPath, edited);

    await check(["update", "task-create-api", "key=task-renamed-api"]);
    expect(await readDoc(oldPath)).toBe(edited);
    expect(await readDoc("tasks-yaml/task-renamed-api.yaml")).toContain(
      "key: task-renamed-api",
    );

    await check(["docs", "render", "--force"]);
    expect(await Bun.file(docPath(oldPath)).exists()).toBe(false);
  });
});
