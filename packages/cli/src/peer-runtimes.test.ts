import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { throwIfError } from "@binder/utils";
import "@binder/utils/tests";
import { changesetInputForNewEntity } from "@binder/repo";
import { CONFIG_FILE } from "@binder/repo/local";
import {
  mockTask1Key,
  mockTask1Uid,
  mockTransactionInitInput,
} from "@binder/repo/mocks";
import { BINDER_DIR } from "./config.ts";
import {
  mockNavPendingTasksEntity,
  mockTaskStatusViewEntity,
} from "./document/navigation.mock.ts";
import { findView } from "./document/navigation.ts";
import { createRealFileSystem } from "./lib/filesystem.ts";
import { createEntityContextCache } from "./lsp/entity-context.ts";
import { mockLog, mockTelemetry, mockUi } from "./runtime.mock.ts";
import { initializeDbRuntime, type RuntimeContextWithDb } from "./runtime.ts";

describe("peer runtimes on one workspace", () => {
  let root: string;
  let closers: (() => void)[];
  let reader: RuntimeContextWithDb;
  let writer: RuntimeContextWithDb;

  const taskPath = `tasks/${mockTask1Key}.md`;

  const openRuntime = async (): Promise<RuntimeContextWithDb> => {
    const binder = join(root, BINDER_DIR);
    const { runtime, close } = throwIfError(
      await initializeDbRuntime({
        config: {
          author: "test",
          paths: {
            root,
            binder,
            data: join(binder, "data"),
            backups: join(binder, "data", "backups"),
            docs: join(root, "docs"),
          },
        },
        telemetry: mockTelemetry,
        log: mockLog,
        ui: mockUi,
        fs: createRealFileSystem(),
      }),
    );
    closers.push(close);
    return runtime;
  };

  const setViewContent = async (viewContent: string) =>
    throwIfError(
      await writer.kg.update({
        author: "test",
        configs: [{ $ref: mockTaskStatusViewEntity.uid, viewContent }],
      }),
    );

  const setTitle = async (runtime: RuntimeContextWithDb, title: string) =>
    throwIfError(
      await runtime.kg.update({
        author: "test",
        records: [{ $ref: mockTask1Uid, title }],
      }),
    );

  const readTaskFile = () => readFile(join(root, "docs", taskPath), "utf-8");

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "binder-peer-runtime-test-"));
    closers = [];
    const configPath = join(root, BINDER_DIR, CONFIG_FILE);
    await mkdir(join(dirname(configPath), "data"), { recursive: true });
    await mkdir(join(root, "docs"));
    await writeFile(configPath, "author: test\n");

    writer = await openRuntime();
    reader = await openRuntime();
    throwIfError(await writer.kg.update(mockTransactionInitInput));
    throwIfError(
      await writer.kg.update({
        author: "test",
        configs: [
          changesetInputForNewEntity<"config">(mockTaskStatusViewEntity),
          changesetInputForNewEntity<"config">({
            ...mockNavPendingTasksEntity,
            path: "tasks/{key}",
          }),
        ],
      }),
    );
    // Fill the reader's caches before the peer commits.
    throwIfError(await reader.nav());
    throwIfError(await reader.views());
  });

  afterEach(() => {
    for (const close of closers) close();
    rmSync(root, { recursive: true, force: true });
  });

  it("navigation follows a path that a peer changed", async () => {
    throwIfError(
      await writer.kg.update({
        author: "test",
        configs: [{ $ref: mockNavPendingTasksEntity.uid, path: "moved/{key}" }],
      }),
    );

    expect(throwIfError(await reader.nav())).toEqual([
      expect.objectContaining({ path: "moved/{key}" }),
    ]);
  });

  it("views follow a template that a peer changed", async () => {
    await setViewContent("# {title}\n\nPEER LAYOUT");

    const view = findView(
      throwIfError(await reader.views()),
      mockTaskStatusViewEntity.key,
    );
    expect(view).toMatchObject({ viewContent: "# {title}\n\nPEER LAYOUT" });
  });

  it("render after a local commit keeps the layout that a peer set", async () => {
    await setViewContent("# {title}\n\nPEER LAYOUT");

    await setTitle(reader, "Local title");

    expect(await readTaskFile()).toContain("# Local title\n\nPEER LAYOUT");
  });

  it("entity context follows a record that a peer changed", async () => {
    const entityContextCache = createEntityContextCache(reader);
    const uri = pathToFileURL(join(root, "docs", "task-list.yaml")).href;
    const loadTitles = async () => {
      const context = throwIfError(
        await entityContextCache.get(
          throwIfError(await reader.kg.getRecordSchema()),
          uri,
          { path: "task-list", query: { filters: { key: mockTask1Key } } },
        ),
      );
      return context.entities.map((entity) => entity.title);
    };
    await setTitle(writer, "First title");
    expect(await loadTitles()).toEqual(["First title"]);

    await setTitle(writer, "Second title");

    expect(await loadTitles()).toEqual(["Second title"]);
  });

  it("navigation and views are reused while the version is unchanged", async () => {
    const navigation = throwIfError(await reader.nav());
    const views = throwIfError(await reader.views());

    expect(throwIfError(await reader.nav())).toBe(navigation);
    expect(throwIfError(await reader.views())).toBe(views);
  });
});
