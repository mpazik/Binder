import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  run,
  createRunHelpers,
  setupWorkspace,
  teardownWorkspace,
} from "./setup.ts";

describe("CLI", () => {
  let dir: string;
  const { check, checkError } = createRunHelpers(() => dir);

  beforeAll(async () => {
    dir = await setupWorkspace();
  });

  afterAll(async () => {
    await teardownWorkspace(dir);
  });

  it("--help exits 0 and shows commands", async () => {
    const result = await run(["--help"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Commands:");
  });

  it("invalid option value is a usage error reported on stderr only", async () => {
    const result = await run(["search", "--limit", "abc"]);
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("error: Expected a number for 'limit'");
    expect(result.stderr).toContain("binder search [query..]");
  });

  describe("schema", () => {
    it("supports --types", async () => {
      await check(["schema", "--types", "Task"], ["Task", "title", "status"]);
    });

    it("supports positional type filters", async () => {
      await check(["schema", "Task", "--format", "json"], (stdout) => {
        expect(Object.keys(JSON.parse(stdout).types)).toEqual(["Task"]);
      });
      await check(
        ["schema", "Task", "Project", "--format", "json"],
        (stdout) => {
          expect(Object.keys(JSON.parse(stdout).types).sort()).toEqual([
            "Project",
            "Task",
          ]);
        },
      );
    });

    it("supports field filtering", async () => {
      await check(["schema", "-f", "status", "--format", "json"], (stdout) => {
        expect(Object.keys(JSON.parse(stdout).fields)).toEqual(["status"]);
      });
      await check(
        ["schema", "Task", "-f", "status", "--format", "json"],
        (stdout) => {
          const parsed = JSON.parse(stdout);
          expect(Object.keys(parsed.types)).toEqual(["Task"]);
          expect(Object.keys(parsed.fields)).toEqual(["status"]);
        },
      );
    });

    it("reports unknown type and field keys with suggestions", async () => {
      await checkError(["schema", "Taskk"], "Task");
      await checkError(["schema", "-f", "statsu"], "status");
    });
  });

  describe("search", () => {
    it("groups equality predicates in one argument", async () => {
      await check(
        ["search", "type=Task status=active", "--format", "json"],
        (stdout) => {
          const { items } = JSON.parse(stdout);
          expect(items.map((item: { key: string }) => item.key)).toEqual([
            "task-create-api",
          ]);
        },
      );
    });

    it("rejects unterminated inner quotes", async () => {
      await checkError(
        ["search", 'type=Task title="unfinished'],
        "Unterminated quoted filter value",
      );
    });

    it("filters and plain text queries", async () => {
      await check(
        ["search", "type=Task", "status=active", "--format", "tsv"],
        (stdout) => {
          const lines = stdout.trim().split("\n");
          expect(lines).toEqual([
            expect.stringContaining("key"),
            expect.stringContaining("task-create-api"),
          ]);
        },
      );

      await check(
        ["search", "authentication", "--format", "json"],
        (stdout) => {
          const { items } = JSON.parse(stdout);
          expect(items.length).toBeGreaterThan(0);
          expect(items[0].key).toBe("task-implement-user-auth");
        },
      );

      await check(
        ["search", "schema", "type=Task", "--format", "json"],
        (stdout) => {
          const { items } = JSON.parse(stdout);
          expect(items.length).toBe(1);
          expect(items[0].key).toBe("task-implement-auth");
        },
      );
    });
  });

  describe("search limit", () => {
    let limitDir: string;
    const taskCount = 63;

    beforeAll(async () => {
      limitDir = await setupWorkspace();
      const file = join(limitDir, "many-tasks.json");
      const records = Array.from({ length: taskCount }, (_, index) => ({
        key: `task-limit-${index + 1}`,
        type: "Task",
        title: `Limit task ${index + 1}`,
        priority: "low",
      }));
      await writeFile(file, JSON.stringify([{ author: "test", records }]));
      const result = await run(["tx", "import", file, "-q"], { cwd: limitDir });
      expect(result.exitCode).toBe(0);
    });

    afterAll(async () => {
      await teardownWorkspace(limitDir);
    });

    const checkLimit = async (
      args: string[],
      expected: { count: number; hasNext: boolean },
    ) => {
      const result = await run(
        ["search", "priority=low", ...args, "--format", "json"],
        { cwd: limitDir },
      );
      expect(result.exitCode).toBe(0);
      const { items, pagination } = JSON.parse(result.stdout);
      expect({
        keys: items.map((item: { key: string }) => item.key),
        hasNext: pagination.hasNext,
        nextCursor: pagination.nextCursor,
      }).toEqual({
        keys: Array.from(
          { length: expected.count },
          (_, index) => `task-limit-${index + 1}`,
        ),
        hasNext: expected.hasNext,
        nextCursor: expected.hasNext ? String(items.at(-1).id) : null,
      });
    };

    it("returns 50 items without a limit", () =>
      checkLimit([], { count: 50, hasNext: true }));

    it("reports more items for a limit below the default", () =>
      checkLimit(["--limit", "5"], { count: 5, hasNext: true }));

    it("returns more than the default for a higher limit", () =>
      checkLimit(["--limit", "60"], { count: 60, hasNext: true }));

    it("returns every match when the limit is above the match count", () =>
      checkLimit(["--limit", "200"], { count: taskCount, hasNext: false }));

    const checkInvalidLimit = async (limit: string) => {
      const result = await run(["search", `--limit=${limit}`], {
        cwd: limitDir,
      });
      expect(result.exitCode).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain(
        "error: Expected a positive whole number for 'limit'",
      );
    };

    it("rejects zero because it can never return an item", () =>
      checkInvalidLimit("0"));

    it("rejects a negative limit", () => checkInvalidLimit("-1"));

    it("rejects a fraction before it reaches the database", () =>
      checkInvalidLimit("1.5"));
  });

  describe("range search", () => {
    it("applies both bounds through the CLI", async () => {
      await check(
        [
          "search",
          "type=Task",
          "id>=3",
          "id<4",
          "-f",
          "key",
          "--format",
          "json",
        ],
        (stdout) => {
          expect(JSON.parse(stdout).items).toEqual([
            { key: "task-implement-auth" },
          ]);
        },
      );
    });
  });

  describe("read", () => {
    it("prints YAML when no format is given", async () => {
      await check(["read", "task-implement-user-auth"], {
        stdout: [
          "key: task-implement-user-auth",
          "title: Implement user authentication",
          "status: pending",
        ],
      });
    });

    it("field selection and relation traversal", async () => {
      await check(
        [
          "read",
          "task-implement-auth",
          "--format",
          "json",
          "-f",
          "key,title,project(key,title)",
        ],
        (stdout) => {
          expect(JSON.parse(stdout)).toEqual({
            key: "task-implement-auth",
            title: "Implement schema generator",
            project: {
              key: "project-binder-system",
              title: "Binder System",
            },
          });
        },
      );
    });
  });

  describe("update and undo/redo", () => {
    it("update entity field", async () => {
      await check(
        ["update", "task-implement-user-auth", "title=Updated auth task"],
        {
          stdout: (stdout) => expect(stdout).toBe("task-implement-user-auth\n"),
          stderr: "Updated auth task",
        },
      );
    });

    it("read back confirms update", async () => {
      await check(
        ["read", "task-implement-user-auth", "--format", "json"],
        (stdout) => {
          expect(JSON.parse(stdout)).toMatchObject({
            key: "task-implement-user-auth",
            title: "Updated auth task",
          });
        },
      );
    });

    it("undo reverts last transaction", async () => {
      await check(["undo"], "Undone successfully");
    });

    it("read back confirms revert after undo", async () => {
      await check(
        ["read", "task-implement-user-auth", "--format", "yaml"],
        "title: Implement user authentication",
      );
    });

    it("redo restores undone transaction", async () => {
      await check(["redo"], "Redone successfully");
    });

    it("invalid data type fails", async () => {
      await checkError(
        ["update", "task-implement-user-auth", "priority=critical"],
        "critical",
      );
    });
  });

  describe("create", () => {
    it("creates entity", async () => {
      await check(
        [
          "create",
          "Task",
          "title=New test task",
          "status=pending",
          "key=task-new",
        ],
        {
          stdout: (stdout) => expect(stdout).toBe("task-new\n"),
          stderr: "task-new (Task) created",
        },
      );
    });

    it("positional key", async () => {
      await check(
        ["create", "Task", "task-positional", "title=Positional key task"],
        "task-positional",
      );
    });

    it("type and key as patches", async () => {
      await check(
        ["create", "type=Task", "key=task-all-patches", "title=All patches"],
        "task-all-patches",
      );
    });

    it("search confirms created entities", async () => {
      await check(["search", "type=Task", "--format", "json"], (stdout) => {
        const keys = JSON.parse(stdout).items.map((i: any) => i.key);
        expect(keys).toEqual(
          expect.arrayContaining([
            "task-new",
            "task-positional",
            "task-all-patches",
          ]),
        );
      });
    });
  });

  describe("delete and undo", () => {
    it("deletes entity and cleans up inverse relations", async () => {
      await check(["delete", "task-create-api", "--format", "json"], {
        stdout: (stdout) =>
          expect(JSON.parse(stdout)).toMatchObject({ author: "test" }),
      });
      await checkError(["read", "task-create-api", "--format", "yaml"]);
      await check(["search", "type=Task", "--format", "json"], (stdout) => {
        const keys = JSON.parse(stdout).items.map((i: any) => i.key);
        expect(keys).not.toContain("task-create-api");
      });
      await check(
        [
          "read",
          "project-binder-system",
          "-f",
          "key,tasks(key)",
          "--format",
          "json",
        ],
        (stdout) => {
          const taskKeys =
            JSON.parse(stdout).tasks?.map((t: any) => t.key) ?? [];
          expect(taskKeys).not.toContain("task-create-api");
        },
      );
    });

    it("undo restores entity and inverse relations", async () => {
      await check(["undo"], "Undone successfully");
      await check(["read", "task-create-api", "--format", "json"], (stdout) => {
        expect(JSON.parse(stdout)).toMatchObject({
          key: "task-create-api",
          title: "Add relationship fields",
          status: "active",
          priority: "medium",
        });
      });
      await check(
        [
          "read",
          "project-binder-system",
          "-f",
          "key,tasks(key)",
          "--format",
          "json",
        ],
        (stdout) => {
          const taskKeys =
            JSON.parse(stdout).tasks?.map((t: any) => t.key) ?? [];
          expect(taskKeys).toContain("task-create-api");
        },
      );
    });
  });

  describe("transactions", () => {
    it("import from file upserts a repeated key", async () => {
      const txFile = join(dir, "extra-tx.yaml");
      // Two entries import as sequential transactions. The second restates the
      // same key+type, so it upserts the record created by the first instead of
      // failing on the unique key.
      await writeFile(
        txFile,
        [
          "- author: test",
          "  records:",
          "    - key: task-imported",
          "      type: Task",
          "      title: Imported task",
          "      status: active",
          "- author: test",
          "  records:",
          "    - key: task-imported",
          "      type: Task",
          "      title: Imported task (revised)",
          "      status: archived",
        ].join("\n"),
      );
      await check(["tx", "import", txFile, "-q"]);

      await check(
        ["search", "type=Task", "key=task-imported", "--format", "json"],
        (stdout) => {
          // A single record carrying the upserted values, not a duplicate.
          expect(JSON.parse(stdout).items).toEqual([
            expect.objectContaining({
              key: "task-imported",
              title: "Imported task (revised)",
              status: "archived",
            }),
          ]);
        },
      );
    });

    it("dry-run applies transactions in order and saves nothing", async () => {
      const txFile = join(dir, "dry-run-tx.yaml");
      await writeFile(
        txFile,
        [
          "- author: test",
          "  configs:",
          "    - key: DryRunMemo",
          "      type: Type",
          "      name: Dry run memo",
          "      fields: [title]",
          "- author: test",
          "  records:",
          "    - key: dry-run-memo-1",
          "      type: DryRunMemo",
          "      title: Remember",
        ].join("\n"),
      );
      await check(["tx", "import", "-d", txFile], "dry-run-memo-1");
      await checkError(["read", "dry-run-memo-1"]);
    });

    it("dry-run exits non-zero when a transaction would fail", async () => {
      const txFile = join(dir, "dry-run-fail-tx.yaml");
      await writeFile(
        txFile,
        [
          "- author: test",
          "  records:",
          "    - key: dry-run-fail-1",
          "      type: NoSuchType",
          "      title: Nope",
        ].join("\n"),
      );
      await checkError(["tx", "import", "-d", txFile], "NoSuchType");
      await checkError(["tx", "import", txFile]);
    });

    it("import reads unquoted YAML values as the type of their field", async () => {
      const txFile = join(dir, "typed-tx.yaml");
      await writeFile(
        txFile,
        [
          "- author: test",
          "  configs:",
          "    - key: yearPeriod",
          "      type: Field",
          "      name: Year Period",
          "      dataType: period",
          "      periodFormat: year",
          "    - key: Year",
          "      type: Type",
          "      name: Year",
          "      fields: [yearPeriod, title]",
          "  records:",
          "    - key: year-2026",
          "      type: Year",
          "      yearPeriod: 2026",
          "      title: 007",
        ].join("\n"),
      );
      await check(["tx", "import", txFile, "-q"]);

      // The number 2026 is stored as the period text, and 007 keeps its zeros.
      await check(["read", "year-2026", "--format", "json"], (stdout) =>
        expect(JSON.parse(stdout)).toMatchObject({
          yearPeriod: "2026",
          title: "007",
        }),
      );

      // Filters read the value as the field type as well.
      for (const filter of [
        "yearPeriod=2026",
        "yearPeriod:in=2025,2026",
        "yearPeriod:range=[2025,2027]",
        "title=007",
      ]) {
        await check(
          ["search", "type=Year", filter, "--format", "json"],
          (stdout) =>
            expect(
              JSON.parse(stdout).items.map((item: { key: string }) => item.key),
            ).toEqual(["year-2026"]),
        );
      }
    });

    it("log prints the history on stdout", async () => {
      await check(["tx", "log"], { stdout: ["Transaction #", "test"] });
    });

    it("verify confirms sync", async () => {
      await check(["journal", "verify"], "Database and log are in sync");
    });

    it("squash merges recent transactions", async () => {
      await check(["tx", "squash", "2", "-y"], "Squashed successfully");
    });

    it("export writes yaml file", async () => {
      const outFile = join(dir, "exported.yaml");
      await check(["tx", "export", "-o", outFile, "-n", "1"]);
      const content = await Bun.file(outFile).text();
      expect(content).toContain("author:");
      expect(content).toContain("records:");
    });

    it("verify after squash", async () => {
      await check(["journal", "verify"], "Database and log are in sync");
    });

    it("rollback trims the log so db and log stay in sync", async () => {
      await check([
        "create",
        "Task",
        "task-rollback-sync",
        "title=Rollback sync",
        "-q",
      ]);
      await check(["tx", "rollback", "1", "-y"], "Rolled back successfully");

      // The journal onRollback handler trims the tx-log; without it the log
      // would run ahead of the DB.
      await check(["journal", "verify"], "Database and log are in sync");
      await checkError(["read", "task-rollback-sync"], "task-rollback-sync");
    });

    it("repair is a no-op when db and log are in sync", async () => {
      await check(["journal", "repair"], "Database and log are in sync");
      // Re-running never duplicates or drops entries.
      await check(["journal", "repair"], "Database and log are in sync");
      await check(["journal", "verify"], "Database and log are in sync");
    });
  });
});
