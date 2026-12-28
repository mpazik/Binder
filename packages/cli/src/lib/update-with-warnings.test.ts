import { beforeEach, describe, expect, it } from "bun:test";
import { fail, throwIfError } from "@binder/utils";
import "@binder/utils/tests";
import {
  changesetInputForNewEntity,
  type EntityChangesetInput,
  type RecordType,
} from "@binder/repo";
import {
  mockTask1Key,
  mockTask1Uid,
  mockTask2Uid,
  mockTransactionInitInput,
} from "@binder/repo/mocks";
import { createMockRuntimeContextWithDb, mockConfig } from "../runtime.mock.ts";
import type { RuntimeContextWithDb } from "../runtime.ts";
import {
  mockStatusNavConfigInput,
  mockTaskStatusViewEntity,
} from "../document/navigation.mock.ts";
import { updateWithWarnings } from "./update-with-warnings.ts";

const taskPath = `tasks/medium ${mockTask1Key}.md`;
const taskFile = `${mockConfig.paths.docs}/${taskPath}`;

describe("updateWithWarnings", () => {
  let ctx: RuntimeContextWithDb;

  const update = (...records: EntityChangesetInput<"record">[]) =>
    updateWithWarnings(ctx.kg, { author: "test", records });

  const setTitle = (title: string) => update({ $ref: mockTask1Uid, title });

  const versionId = async () => Number(throwIfError(await ctx.kg.version()).id);

  const editTaskFile = async () => {
    const content = throwIfError(await ctx.fs.readFile(taskFile));
    const edited = content.replace("Rendered title", "Unsynced title");
    throwIfError(await ctx.fs.writeFile(taskFile, edited));
  };

  const failLogAppends = (shouldFail: (content: string) => boolean) => {
    const { appendFile } = ctx.fs;
    ctx.fs.appendFile = async (path, content) =>
      shouldFail(content)
        ? fail("disk-full", "disk full")
        : appendFile(path, content);
  };

  const failRenderedWrites = (content: string) => {
    const { writeFile } = ctx.fs;
    ctx.fs.writeFile = async (path, data) =>
      data.includes(content)
        ? fail("disk-full", `Cannot write ${path}`)
        : writeFile(path, data);
  };

  beforeEach(async () => {
    ctx = await createMockRuntimeContextWithDb();
    throwIfError(await ctx.kg.update(mockTransactionInitInput));
    throwIfError(
      await ctx.kg.update({
        author: "test",
        configs: [
          changesetInputForNewEntity<"config">(mockTaskStatusViewEntity),
          ...mockStatusNavConfigInput,
        ],
      }),
    );
    throwIfError(await setTitle("Rendered title"));
  });

  it("change with a rendered file and an updated log has no warnings", async () => {
    const outcome = throwIfError(await setTitle("Clean title"));

    expect(outcome.warnings).toEqual([]);
    expect(await versionId()).toBe(Number(outcome.transaction.id));
  });

  it("record of an unknown type is rejected without a commit", async () => {
    const before = await versionId();

    const result = await update({
      type: "Missing" as RecordType,
      title: "Rejected",
    });

    expect(result).toBeErr();
    expect(await versionId()).toBe(before);
  });

  it("change to a record with unsynced file edits is committed with a warning", async () => {
    await editTaskFile();

    const outcome = throwIfError(await setTitle("Database title"));

    expect(outcome.warnings).toEqual([
      {
        subscriber: "docs",
        error: expect.objectContaining({
          key: "docs-diverged",
          data: { paths: [taskPath] },
        }),
      },
    ]);
    expect(await versionId()).toBe(Number(outcome.transaction.id));
  });

  it("change whose file cannot be written is committed with a warning", async () => {
    failRenderedWrites("Unwritable title");

    const outcome = throwIfError(await setTitle("Unwritable title"));

    expect(outcome.warnings).toEqual([
      {
        subscriber: "docs",
        error: expect.objectContaining({ key: "render-partial" }),
      },
    ]);
    expect(await versionId()).toBe(Number(outcome.transaction.id));
  });

  it("write failure in one file also names another file with unsynced edits", async () => {
    await editTaskFile();
    failRenderedWrites("Unwritable title");

    const outcome = throwIfError(
      await update(
        { $ref: mockTask1Uid, title: "Database title" },
        { $ref: mockTask2Uid, title: "Unwritable title" },
      ),
    );

    expect(outcome.warnings).toEqual([
      {
        subscriber: "docs",
        error: expect.objectContaining({
          key: "render-partial",
          data: {
            errors: [expect.objectContaining({ key: "disk-full" })],
            divergedPaths: [taskPath],
          },
        }),
      },
    ]);
  });

  it("change missing from the transaction log is committed with a warning", async () => {
    failLogAppends(() => true);

    const outcome = throwIfError(await setTitle("Not in the log"));

    expect(outcome.warnings).toEqual([
      {
        subscriber: "journal",
        error: expect.objectContaining({
          key: "journal-sync-failed",
          cause: expect.objectContaining({ key: "disk-full" }),
        }),
      },
    ]);
    expect(await versionId()).toBe(Number(outcome.transaction.id));
  });

  it("concurrent changes get only their own transaction log warnings", async () => {
    let failures = 0;
    failLogAppends(() => ++failures <= 2);

    const [first, second, third] = await Promise.all([
      setTitle("First title"),
      setTitle("Second title"),
      setTitle("Third title"),
    ]);

    const subscribers = [first, second, third].map((result) =>
      throwIfError(result).warnings.map(({ subscriber }) => subscriber),
    );
    expect(subscribers).toEqual([["journal"], ["journal"], []]);
  });
});
