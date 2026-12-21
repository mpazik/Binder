import { beforeEach, describe, expect, it } from "bun:test";
import { throwIfError } from "@binder/utils";
import "@binder/utils/tests";
import type {
  EntityChangesetInput,
  KnowledgeGraph,
  RecordKey,
} from "@binder/repo";
import {
  mockProjectKey,
  mockTask1Key,
  mockTask2Record,
  mockTaskTypeKey,
  mockTransactionInitInput,
} from "@binder/repo/mocks";
import { createMockRuntimeContextWithDb } from "../runtime.mock.ts";
import { mutationRefs } from "./mutation-refs.ts";

describe("mutationRefs", () => {
  let kg: KnowledgeGraph;
  const newKey = "task-new" as RecordKey;

  beforeEach(async () => {
    kg = (await createMockRuntimeContextWithDb()).kg;
    throwIfError(await kg.update(mockTransactionInitInput));
  });

  const apply = async (inputs: EntityChangesetInput<"record">[]) => {
    const transaction = throwIfError(
      await kg.update({ author: "test-user", records: inputs }),
    );
    return { transaction, refs: mutationRefs("record", inputs, transaction) };
  };

  it("created record with a key is referenced by its key", async () => {
    const { refs } = await apply([
      { type: mockTaskTypeKey, key: newKey, title: "New" },
    ]);

    expect(refs).toEqual([newKey]);
  });

  it("created record without a key is referenced by its uid", async () => {
    const { refs, transaction } = await apply([
      { type: mockTaskTypeKey, title: "No key" },
    ]);

    const createdUids = Object.values(transaction.records).map(
      (changeset) => changeset.uid,
    );
    expect(createdUids).toHaveLength(1);
    expect<unknown>(refs).toEqual(createdUids);
  });

  it("create input for an existing key is referenced by that key", async () => {
    const { refs } = await apply([
      { type: mockTaskTypeKey, key: mockTask1Key, title: "Upserted" },
    ]);

    expect(refs).toEqual([mockTask1Key]);
  });

  it("renamed record is referenced by its new key", async () => {
    const { refs } = await apply([{ $ref: mockTask1Key, key: newKey }]);

    expect(refs).toEqual([newKey]);
  });

  it("relation update stored on the related record references only the input record", async () => {
    const { refs, transaction } = await apply([
      { $ref: mockProjectKey, tasks: [["remove", mockTask2Record.uid]] },
    ]);

    expect(Object.keys(transaction.records)).toEqual([mockTask2Record.uid]);
    expect(refs).toEqual([mockProjectKey]);
  });
});
