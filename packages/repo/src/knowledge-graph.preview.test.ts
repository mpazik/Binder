import { beforeEach, describe, expect, it } from "bun:test";
import { fail, isErr, ok, type ResultAsync, throwIfError } from "@binder/utils";
import "@binder/utils/tests";
import { getTestDatabase } from "./db.mock.ts";
import { type KnowledgeGraph, openKnowledgeGraph } from "./knowledge-graph.ts";
import type { TransactionInput } from "./model";
import { mockTask1Record, mockTask1Uid } from "./model/record.mock.ts";
import { mockTransactionInitInput } from "./model/transaction-input.mock.ts";
import { mockAuthor } from "./model/transaction.mock.ts";

describe("knowledge graph preview", () => {
  let kg: KnowledgeGraph;

  beforeEach(async () => {
    kg = openKnowledgeGraph(getTestDatabase());
    throwIfError(await kg.update(mockTransactionInitInput));
  });

  const setTitle = (title: string): TransactionInput => ({
    author: mockAuthor,
    records: [{ $ref: mockTask1Uid, title }],
  });

  const readTitle = async (): ResultAsync<unknown> => {
    const task = await kg.fetchEntity(mockTask1Uid);
    return isErr(task) ? task : ok(task.data.title);
  };

  const checkUnchanged = async () => {
    expect(await readTitle()).toEqual(ok(mockTask1Record.title));
    expect(throwIfError(await kg.version()).id).toEqual(1 as never);
  };

  it("nested preview adds to the outer state and is rolled back on its own", async () => {
    const titles = await kg.preview([setTitle("Outer")], async () => {
      const inner = await kg.preview([setTitle("Inner")], readTitle);
      return ok([throwIfError(inner), throwIfError(await readTitle())]);
    });

    expect(titles).toEqual(ok(["Inner", "Outer"]));
    await checkUnchanged();
  });

  it("failed read inside a preview is reported and leaves the graph unchanged", async () => {
    const result = await kg.preview([setTitle("Preview")], async () =>
      fail("read-failed", "Read failed"),
    );

    expect(result).toBeErrWithKey("read-failed");
    await checkUnchanged();
  });

  it("removal of a tag that the task does not have is refused", async () => {
    const result = await kg.preview(
      [
        {
          author: mockAuthor,
          records: [{ $ref: mockTask1Uid, tags: [["remove", "missing"]] }],
        },
      ],
      readTitle,
    );

    expect(result).toBeErr();
    await checkUnchanged();
  });
});
