import { dirname, relative } from "path";
import { beforeEach, describe, expect, it } from "bun:test";
import { throwIfError } from "@binder/utils";
import {
  type EntityUid,
  type GraphVersion,
  type TransactionId,
  versionFromTransaction,
} from "@binder/repo";
import { mockTransactionInit } from "@binder/repo/mocks";
import { getTestDatabaseCli } from "../db/db.mock.ts";
import type { DatabaseCli } from "../db";
import { BINDER_DIR } from "../config.ts";
import { mockConfig } from "../runtime.mock.ts";
import {
  createInMemoryFileSystem,
  type MockFileSystem,
} from "./filesystem.mock.ts";
import {
  acceptSyncedFormatting,
  calculateContentHash,
  calculateSnapshotHash,
  cleanupOrphanSnapshots,
  getSnapshotMetadata,
  type IsAccounted,
  isRenderInputUnchanged,
  modifiedSnapshots,
  refreshSnapshotMetadata,
  resolveSnapshotPath,
  saveSnapshot,
  saveSnapshotMetadata,
  type SnapshotChangeMetadata,
  type SnapshotMetadata,
  type SnapshotMode,
} from "./snapshot.ts";

const paths = mockConfig.paths;
const { docs: docsPath } = paths;
const filePath = `${docsPath}/test.md`;
const filePath2 = `${docsPath}/test2.md`;

const version: GraphVersion = versionFromTransaction(mockTransactionInit);
const mockEntityUid = "mock-entity-uid" as EntityUid;

describe("snapshot", () => {
  let fs: MockFileSystem;
  let db: DatabaseCli;

  beforeEach(async () => {
    fs = createInMemoryFileSystem();
    await fs.mkdir(docsPath, { recursive: true });
    db = getTestDatabaseCli();
  });

  describe("calculateSnapshotHash", () => {
    it("calculates SHA-256 hash of file content", async () => {
      await fs.writeFile(filePath, "hello world");
      const hash = await calculateSnapshotHash(fs, filePath);
      expect(hash).toBe(
        "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9",
      );
    });

    it("returns consistent hash for same file content", async () => {
      await fs.writeFile(filePath, "test content");
      await fs.writeFile(filePath2, "test content");
      const hash1 = await calculateSnapshotHash(fs, filePath);
      const hash2 = await calculateSnapshotHash(fs, filePath2);
      expect(hash1).toBe(hash2);
    });

    it("returns different hash for different file content", async () => {
      await fs.writeFile(filePath, "content one");
      await fs.writeFile(filePath2, "content two");
      const hash1 = await calculateSnapshotHash(fs, filePath);
      const hash2 = await calculateSnapshotHash(fs, filePath2);
      expect(hash1).not.toBe(hash2);
    });
  });

  describe("saveSnapshot", () => {
    const rejectAll: IsAccounted = async () => false;

    const save = (
      content: string,
      options: {
        mode?: SnapshotMode;
        inputHash?: string;
        isAccounted?: IsAccounted;
      } = {},
    ) =>
      saveSnapshot(db, fs, paths, filePath, content, version, mockEntityUid, {
        ...options,
        isAccounted: options.isAccounted ?? rejectAll,
      }).then(throwIfError);

    const readFile = async () => throwIfError(await fs.readFile(filePath));

    const check = async (
      scenario: { existingContent?: string; newContent: string },
      expectedResult: "written" | "skipped",
    ) => {
      if (scenario.existingContent !== undefined)
        await save(scenario.existingContent);

      expect(await save(scenario.newContent)).toBe(expectedResult);
      expect(await readFile()).toBe(scenario.newContent);

      const metadata = throwIfError(getSnapshotMetadata(db));
      expect(metadata).toEqual([
        {
          id: 1,
          path: "test.md",
          txId: version.id,
          entityUid: mockEntityUid,
          ...throwIfError(fs.stat(filePath)),
          hash: await calculateSnapshotHash(fs, filePath),
          inputHash: null,
        },
      ]);
    };

    it("writes new file", async () => {
      await check({ newContent: "hello" }, "written");
    });

    it("skips write when content unchanged", async () => {
      await check({ existingContent: "hello", newContent: "hello" }, "skipped");
    });

    it("writes when content changes", async () => {
      await check({ existingContent: "hello", newContent: "world" }, "written");
    });

    describe("input hash", () => {
      const isUnchanged = (inputHash: string) =>
        isRenderInputUnchanged(db, fs, paths, filePath, inputHash);

      it("does not replace a newer snapshot with formatting read earlier", async () => {
        await save("hello", { inputHash: "first" });
        const [snapshot] = throwIfError(getSnapshotMetadata(db));
        await save("world", { inputHash: "next" });
        const current = throwIfError(getSnapshotMetadata(db));

        throwIfError(
          await acceptSyncedFormatting(db, [
            {
              path: "test.md",
              txId: version.id,
              previousHash: snapshot!.hash,
              hash: calculateContentHash("hello\n"),
              size: 6,
              mtime: 123,
            },
          ]),
        );
        expect(throwIfError(getSnapshotMetadata(db))).toEqual(current);
      });

      it("matches only the input hash of the last write", async () => {
        await save("hello", { inputHash: "in-1" });
        expect(await isUnchanged("in-1")).toBe(true);
        expect(await isUnchanged("in-2")).toBe(false);
      });

      it("skips the write and stores the new input hash when the content is unchanged", async () => {
        await save("hello", { inputHash: "in-1" });
        expect(await save("hello", { inputHash: "in-2" })).toBe("skipped");
        expect(await isUnchanged("in-2")).toBe(true);
      });

      it("old input hash no longer matches after a write without one", async () => {
        await save("hello", { inputHash: "in-1" });
        await save("world");
        expect(await isUnchanged("in-1")).toBe(false);
      });

      it("clears the input hash when metadata is refreshed", async () => {
        await save("hello", { inputHash: "in-1" });
        throwIfError(await fs.writeFile(filePath, "edited"));
        throwIfError(
          refreshSnapshotMetadata(
            db,
            fs,
            paths,
            filePath,
            "edited",
            version,
            mockEntityUid,
          ),
        );
        expect(await isUnchanged("in-1")).toBe(false);
      });

      it("input hash does not match when the file is missing", async () => {
        await save("hello", { inputHash: "in-1" });
        throwIfError(await fs.rm(filePath));
        expect(await isUnchanged("in-1")).toBe(false);
      });
    });

    describe("mode=fast (default)", () => {
      it("skips when hash matches without checking file content", async () => {
        await save("hello");
        // Simulate a bad edit after failed sync
        await fs.writeFile(filePath, "bad edit");

        expect(await save("hello", { mode: "fast" })).toBe("skipped");
        expect(await readFile()).toBe("bad edit");
      });

      it("keeps a file edited since the last render", async () => {
        await save("hello");
        await fs.writeFile(filePath, "local edit");
        const before = throwIfError(getSnapshotMetadata(db));

        expect(await save("world")).toBe("skipped-diverged");
        expect(await readFile()).toBe("local edit");
        expect(throwIfError(getSnapshotMetadata(db))).toEqual(before);
      });

      it("replaces an edited file that the knowledge graph accounts for", async () => {
        await save("hello");
        await fs.writeFile(filePath, "synced edit");
        const checked: Parameters<IsAccounted>[0][] = [];
        const isAccounted: IsAccounted = async (file) => {
          checked.push(file);
          return true;
        };

        expect(await save("world", { isAccounted })).toBe("written");
        expect(await readFile()).toBe("world");
        expect(checked).toEqual([
          { path: "test.md", content: "synced edit", entityUid: mockEntityUid },
        ]);
      });

      it("refuses to overwrite an unsynced edit with the snapshot's size and timestamp", async () => {
        await save("hello");
        const original = throwIfError(fs.stat(filePath));
        fs.files.get(filePath)!.content = "local";
        expect(throwIfError(fs.stat(filePath))).toEqual(original);

        expect(await save("world")).toBe("skipped-diverged");
        expect(await readFile()).toBe("local");
      });

      it("keeps an untracked file", async () => {
        await fs.writeFile(filePath, "draft");

        expect(await save("hello")).toBe("skipped-diverged");
        expect(await readFile()).toBe("draft");
        expect(throwIfError(getSnapshotMetadata(db))).toEqual([]);
      });

      it("writes over an untracked file that already has the new content", async () => {
        await fs.writeFile(filePath, "hello");

        expect(await save("hello")).toBe("written");
        expect(throwIfError(getSnapshotMetadata(db))).toHaveLength(1);
      });
    });

    describe("mode=verify", () => {
      it("skips when file content matches snapshot", async () => {
        await save("hello");
        expect(await save("hello", { mode: "verify" })).toBe("skipped");
      });

      it("returns skipped-diverged when file content differs from snapshot", async () => {
        await save("hello");
        await fs.writeFile(filePath, "bad edit");

        expect(await save("hello", { mode: "verify" })).toBe(
          "skipped-diverged",
        );
        expect(await readFile()).toBe("bad edit");
      });

      it("keeps an edited file when the new content differs", async () => {
        await save("hello");
        await fs.writeFile(filePath, "bad edit");

        expect(await save("world", { mode: "verify" })).toBe(
          "skipped-diverged",
        );
        expect(await readFile()).toBe("bad edit");
      });
    });

    describe("mode=force", () => {
      it("overwrites when file content differs from snapshot", async () => {
        await save("hello");
        await fs.writeFile(filePath, "bad edit");

        expect(await save("hello", { mode: "force" })).toBe("written");
        expect(await readFile()).toBe("hello");
      });

      it("overwrites an edited file when the new content differs", async () => {
        await save("hello");
        await fs.writeFile(filePath, "bad edit");

        expect(await save("world", { mode: "force" })).toBe("written");
        expect(await readFile()).toBe("world");
      });

      it("skips when file content matches snapshot", async () => {
        await save("hello");
        expect(await save("hello", { mode: "force" })).toBe("skipped");
      });
    });
  });

  describe("cleanupOrphanSnapshots", () => {
    const cleanup = (
      isAccounted: IsAccounted = async () => false,
      mode?: SnapshotMode,
    ) =>
      cleanupOrphanSnapshots(db, fs, paths, [], "record", {
        isAccounted,
        mode,
      }).then(throwIfError);

    beforeEach(async () => {
      throwIfError(
        await saveSnapshot(
          db,
          fs,
          paths,
          filePath,
          "hello",
          version,
          mockEntityUid,
          { isAccounted: async () => false },
        ),
      );
    });

    const fileExists = () => fs.exists(filePath);
    const metadataPaths = () =>
      throwIfError(getSnapshotMetadata(db)).map((m) => m.path);

    it("deletes an unchanged file and its metadata", async () => {
      expect(await cleanup()).toEqual([]);
      expect(await fileExists()).toBe(false);
      expect(metadataPaths()).toEqual([]);
    });

    it("keeps an edited file and its metadata", async () => {
      await fs.writeFile(filePath, "local edit");

      expect(await cleanup()).toEqual(["test.md"]);
      expect(throwIfError(await fs.readFile(filePath))).toBe("local edit");
      expect(metadataPaths()).toEqual(["test.md"]);
    });

    it("deletes an edited file that the knowledge graph accounts for", async () => {
      await fs.writeFile(filePath, "synced edit");

      expect(await cleanup(async () => true)).toEqual([]);
      expect(await fileExists()).toBe(false);
    });

    it("deletes an edited file in force mode", async () => {
      await fs.writeFile(filePath, "local edit");

      expect(await cleanup(undefined, "force")).toEqual([]);
      expect(await fileExists()).toBe(false);
      expect(metadataPaths()).toEqual([]);
    });

    it("removes metadata of a file that no longer exists", async () => {
      throwIfError(await fs.rm(filePath));

      expect(await cleanup()).toEqual([]);
      expect(metadataPaths()).toEqual([]);
    });
  });

  describe("modifiedSnapshots", () => {
    const toAbsolutePath = (path: string) =>
      path.startsWith(BINDER_DIR)
        ? `${paths.binder}/${path.slice(BINDER_DIR.length + 1)}`
        : `${docsPath}/${path}`;

    type MetadataInput = Omit<
      SnapshotMetadata,
      "id" | "txId" | "entityUid" | "mtime" | "size" | "hash"
    > &
      Partial<
        Pick<SnapshotMetadata, "txId" | "entityUid" | "mtime" | "size" | "hash">
      >;

    const check = async (
      scenario: {
        files?: { path: string; content: string }[];
        metadata?: MetadataInput[];
        scope?: string;
        ignorePatterns?: string[];
        includePatterns?: string[];
      },
      expected: SnapshotChangeMetadata[],
    ) => {
      if (scenario.scope) await fs.mkdir(scenario.scope, { recursive: true });
      for (const { path, content } of scenario.files ?? []) {
        const abs = toAbsolutePath(path);
        await fs.mkdir(dirname(abs), { recursive: true });
        await fs.writeFile(abs, content);
      }

      const metadata = await Promise.all(
        (scenario.metadata ?? []).map(async (m) => {
          const abs = toAbsolutePath(m.path);
          const stat = fs.stat(abs);
          return {
            path: m.path,
            txId: m.txId ?? version.id,
            entityUid: m.entityUid ?? mockEntityUid,
            mtime: m.mtime ?? Date.now() + 1000,
            size: m.size ?? stat.data?.size ?? 0,
            hash:
              m.hash ??
              (stat.data ? await calculateSnapshotHash(fs, abs) : "mock"),
          };
        }),
      );
      await saveSnapshotMetadata(db, metadata);

      const result = throwIfError(
        await modifiedSnapshots(
          db,
          fs,
          mockConfig.paths,
          scenario.scope ?? docsPath,
          {
            exclude: scenario.ignorePatterns,
            include: scenario.includePatterns,
          },
        ),
      );
      expect(result).toEqual(expected);
    };

    it("detects new untracked file", async () => {
      await check({ files: [{ path: "test.md", content: "new content" }] }, [
        { type: "untracked", path: "test.md" },
      ]);
    });

    it("ignores unchanged files", async () => {
      await check(
        {
          files: [{ path: "test.md", content: "unchanged" }],
          metadata: [{ path: "test.md" }],
        },
        [],
      );
    });

    it("detects updated file with newer mtime", async () => {
      await check(
        {
          files: [{ path: "test.md", content: "updated" }],
          metadata: [{ path: "test.md", mtime: 1000, hash: "old" }],
        },
        [
          {
            type: "updated",
            path: "test.md",
            txId: version.id,
            entityUid: mockEntityUid,
          },
        ],
      );
    });

    it("detects outdated file with older mtime", async () => {
      await check(
        {
          files: [{ path: "test.md", content: "current" }],
          metadata: [
            { path: "test.md", mtime: Date.now() + 10000, hash: "new" },
          ],
        },
        [
          {
            type: "outdated",
            path: "test.md",
            txId: version.id,
            entityUid: mockEntityUid,
          },
        ],
      );
    });

    it("detects removed file", async () => {
      await check(
        { metadata: [{ path: "test.md", mtime: 1000, size: 10, hash: "x" }] },
        [
          {
            type: "removed",
            path: "test.md",
            txId: version.id,
            entityUid: mockEntityUid,
          },
        ],
      );
    });

    it("handles multiple files with different change types", async () => {
      await check(
        {
          files: [
            { path: "untracked.md", content: "new" },
            { path: "updated.md", content: "modified" },
          ],
          metadata: [
            {
              path: "updated.md",
              txId: 2 as TransactionId,
              mtime: 1000,
              hash: "old",
            },
            {
              path: "removed.md",
              txId: 3 as TransactionId,
              mtime: 1000,
              size: 5,
              hash: "x",
            },
          ],
        },
        [
          { type: "untracked", path: "untracked.md" },
          {
            type: "updated",
            path: "updated.md",
            txId: 2 as TransactionId,
            entityUid: mockEntityUid,
          },
          {
            type: "removed",
            path: "removed.md",
            txId: 3 as TransactionId,
            entityUid: mockEntityUid,
          },
        ],
      );
    });

    it("scopes to subdirectory when scopePath provided", async () => {
      await check(
        {
          files: [
            { path: "tasks/task1.md", content: "task" },
            { path: "other.md", content: "other" },
          ],
          scope: `${docsPath}/tasks`,
        },
        [{ type: "untracked", path: "tasks/task1.md" }],
      );
    });

    it("only detects removed files in scope when scopePath provided", async () => {
      await check(
        {
          metadata: [
            { path: "tasks/removed1.md", mtime: 1000, size: 5, hash: "a" },
            { path: "removed2.md", mtime: 1000, size: 5, hash: "b" },
          ],
          scope: `${docsPath}/tasks`,
        },
        [
          {
            type: "removed",
            path: "tasks/removed1.md",
            txId: version.id,
            entityUid: mockEntityUid,
          },
        ],
      );
    });

    it("handles when scopePath is a file", async () => {
      await check(
        {
          files: [
            { path: "file1.md", content: "updated" },
            { path: "file2.md", content: "other" },
          ],
          metadata: [{ path: "file1.md", mtime: 1000, hash: "old" }],
          scope: `${docsPath}/file1.md`,
        },
        [
          {
            type: "updated",
            path: "file1.md",
            txId: version.id,
            entityUid: mockEntityUid,
          },
        ],
      );
    });

    it("handles unchanged config file in .binder directory", async () => {
      await check(
        {
          files: [{ path: `${BINDER_DIR}/fields.yaml`, content: "config" }],
          metadata: [{ path: `${BINDER_DIR}/fields.yaml` }],
          scope: paths.binder,
        },
        [],
      );
    });

    it("detects new config file in .binder directory", async () => {
      await check(
        {
          files: [
            { path: `${BINDER_DIR}/types.yaml`, content: "- name: Task" },
          ],
          scope: paths.binder,
        },
        [{ type: "untracked", path: `${BINDER_DIR}/types.yaml` }],
      );
    });

    it("detects updated config file in .binder directory", async () => {
      await check(
        {
          files: [{ path: `${BINDER_DIR}/fields.yaml`, content: "updated" }],
          metadata: [
            { path: `${BINDER_DIR}/fields.yaml`, mtime: 1000, hash: "old" },
          ],
          scope: paths.binder,
        },
        [
          {
            type: "updated",
            path: `${BINDER_DIR}/fields.yaml`,
            txId: version.id,
            entityUid: mockEntityUid,
          },
        ],
      );
    });

    it("does not include config files when scanning docs directory", async () => {
      await check(
        {
          metadata: [
            {
              path: `${BINDER_DIR}/fields.yaml`,
              mtime: 1000,
              size: 5,
              hash: "x",
            },
          ],
        },
        [],
      );
    });

    it("only reports removed files matching includePatterns", async () => {
      await check(
        {
          metadata: [
            {
              path: `${BINDER_DIR}/fields.yaml`,
              mtime: 1000,
              size: 5,
              hash: "a",
            },
            {
              path: `${BINDER_DIR}/backup.bac`,
              mtime: 1000,
              size: 5,
              hash: "b",
            },
          ],
          includePatterns: [`${BINDER_DIR}/*.yaml`],
          scope: paths.binder,
        },
        [
          {
            type: "removed",
            path: `${BINDER_DIR}/fields.yaml`,
            txId: version.id,
            entityUid: mockEntityUid,
          },
        ],
      );
    });

    it("applies both include and exclude patterns", async () => {
      await check(
        {
          files: [
            { path: "tasks/task1.md", content: "task" },
            { path: "tasks/task2.md", content: "task" },
            { path: "tasks/draft.md", content: "draft" },
            { path: "notes/note.md", content: "note" },
          ],
          includePatterns: ["tasks/**/*.md"],
          ignorePatterns: ["**/draft.md"],
        },
        [
          { type: "untracked", path: "tasks/task1.md" },
          { type: "untracked", path: "tasks/task2.md" },
        ],
      );
    });
  });

  describe("resolveSnapshotPath", () => {
    const check = (input: string | undefined, expected: string) => {
      expect(resolveSnapshotPath(input, paths)).toBe(expected);
    };

    it("returns paths.docs when path is undefined", () => {
      check(undefined, paths.docs);
    });

    it("returns absolute path as-is", () => {
      check("/some/absolute/path", "/some/absolute/path");
    });

    it("resolves binder-relative path against paths.root", () => {
      check(
        `${BINDER_DIR}/config.yaml`,
        `${paths.root}/${BINDER_DIR}/config.yaml`,
      );
    });

    it("resolves root-relative docs path against paths.root", () => {
      const docsDir = relative(paths.root, paths.docs);
      check(`${docsDir}/tasks/foo.md`, `${paths.root}/${docsDir}/tasks/foo.md`);
    });

    it("resolves snapshot-relative path against paths.docs", () => {
      check("tasks/foo.md", `${paths.docs}/tasks/foo.md`);
    });
  });
});
