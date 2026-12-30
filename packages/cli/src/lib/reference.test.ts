import { beforeEach, describe, expect, it } from "bun:test";
import { throwIfError } from "@binder/utils";
import "@binder/utils/tests";
import {
  changesetInputForNewEntity,
  type ConfigKey,
  type FieldsetNested,
  type KnowledgeGraph,
  type RecordKey,
  type RecordUid,
} from "@binder/repo";
import {
  mockAliasesField,
  mockAssignedToField,
  mockAttributedRecordSchema,
  mockOwnersFieldKey,
  mockRecordSchema,
  mockProjectField,
  mockProjectKey,
  mockProjectRecord,
  mockProjectUid,
  mockRelatedToFieldKey,
  mockTask2Record,
  mockTask3Record,
  mockTaskTypeKey,
  mockTasksField,
  mockTransactionInitInput,
  mockUserRecord,
  mockUserUid,
} from "@binder/repo/mocks";
import { createMockRuntimeContextWithDb } from "../runtime.mock";
import { mockDocumentTransactionInput } from "../document/document.mock";
import {
  formatReferences,
  formatReferencesList,
  normalizeReferences,
  normalizeReferencesList,
} from "./reference";

// More tasks than the default search limit of 50.
const manyTasks = Array.from({ length: 60 }, (_, index) => {
  const number = String(index + 1).padStart(2, "0");
  return {
    uid: `_taskMany${number}` as RecordUid,
    key: `task-many-${number}` as RecordKey,
    type: mockTaskTypeKey,
    title: `Task ${number}`,
  };
});
const manyUids = manyTasks.map((task) => task.uid);
const manyKeys = manyTasks.map((task) => task.key);

describe("reference", () => {
  let kg: KnowledgeGraph;

  beforeEach(async () => {
    kg = (await createMockRuntimeContextWithDb()).kg;
    throwIfError(await kg.update(mockTransactionInitInput));
    throwIfError(await kg.update(mockDocumentTransactionInput));
  });

  describe("normalizeReferences", () => {
    const check = async (input: FieldsetNested, expected: FieldsetNested) => {
      const result = throwIfError(
        await normalizeReferences(input, mockRecordSchema, kg),
      );
      expect(result).toEqual(expected);
    };

    it("converts key to uid for relation field", async () => {
      await check(
        { title: "Test Task", [mockProjectField.key]: mockProjectKey },
        { title: "Test Task", [mockProjectField.key]: mockProjectUid },
      );
    });

    it("keeps uid unchanged for relation field", async () => {
      await check(
        { title: "Test Task", [mockProjectField.key]: mockProjectUid },
        { title: "Test Task", [mockProjectField.key]: mockProjectUid },
      );
    });

    it("keeps non-relation fields unchanged", async () => {
      const entity = {
        title: "Test Task",
        status: "todo",
        description: "Some description",
      };
      await check(entity, entity);
    });

    it("passes through unresolvable relation value", async () => {
      await check(
        { title: "Test Task", [mockProjectField.key]: "nonexistent-key" },
        { title: "Test Task", [mockProjectField.key]: "nonexistent-key" },
      );
    });

    it("converts every key when there are more than the default search limit", async () => {
      throwIfError(await kg.update({ author: "test", records: manyTasks }));

      await check(
        { [mockRelatedToFieldKey]: manyKeys },
        { [mockRelatedToFieldKey]: manyUids },
      );
    });

    it("resolves the project key on the record but not inside properties", async () => {
      const properties = {
        [mockProjectField.key]: mockProjectKey,
        entries: [{ label: { visible: true } }],
      };
      await check(
        { [mockProjectField.key]: mockProjectKey, properties },
        { [mockProjectField.key]: mockProjectUid, properties },
      );
    });

    it("normalizes nested relation references", async () => {
      await check(
        {
          ...mockProjectRecord,
          [mockTasksField.key]: [
            { ...mockTask2Record, [mockProjectField.key]: mockProjectKey },
          ],
        },
        {
          ...mockProjectRecord,
          [mockTasksField.key]: [
            { ...mockTask2Record, [mockProjectField.key]: mockProjectUid },
          ],
        },
      );
    });

    it("preserves tuples in canonical format", async () => {
      await check(
        {
          title: "Test",
          fields: [["title", { required: true }], "status"],
        },
        {
          title: "Test",
          fields: [["title", { required: true }], "status"],
        },
      );
    });

    it("converts ObjTuples to canonical tuple format", async () => {
      await check(
        {
          title: "Test",
          fields: [{ title: { required: true } }, "status"],
        },
        {
          title: "Test",
          fields: [["title", { required: true }], "status"],
        },
      );
    });
  });

  describe("formatReferences", () => {
    const check = async (input: FieldsetNested, expected: FieldsetNested) => {
      const result = throwIfError(
        await formatReferences(input, mockRecordSchema, kg),
      );
      expect(result).toEqual(expected);
    };

    it("converts uid to key for relation field", async () => {
      await check(
        { title: "Test Task", [mockProjectField.key]: mockProjectUid },
        { title: "Test Task", [mockProjectField.key]: mockProjectKey },
      );
    });

    it("keeps key unchanged for relation field", async () => {
      await check(
        { title: "Test Task", [mockProjectField.key]: mockProjectKey },
        { title: "Test Task", [mockProjectField.key]: mockProjectKey },
      );
    });

    it("keeps the uid of a record without a key", async () => {
      const userRecord = changesetInputForNewEntity(mockUserRecord);
      throwIfError(await kg.update({ author: "test", records: [userRecord] }));

      await check(
        {
          [mockAssignedToField.key]: mockUserUid,
          [mockRelatedToFieldKey]: [mockUserUid],
        },
        {
          [mockAssignedToField.key]: mockUserUid,
          [mockRelatedToFieldKey]: [mockUserUid],
        },
      );
    });

    it("converts every uid when there are more than the default search limit", async () => {
      const userRecord = changesetInputForNewEntity<"record">(mockUserRecord);
      throwIfError(
        await kg.update({
          author: "test",
          records: [...manyTasks, userRecord],
        }),
      );

      await check(
        { [mockRelatedToFieldKey]: [...manyUids, mockUserUid] },
        { [mockRelatedToFieldKey]: [...manyKeys, mockUserUid] },
      );
    });

    it("formats nested relation references", async () => {
      await check(
        {
          ...mockProjectRecord,
          [mockTasksField.key]: [
            { ...mockTask2Record, [mockProjectField.key]: mockProjectUid },
          ],
        },
        {
          ...mockProjectRecord,
          [mockTasksField.key]: [
            { ...mockTask2Record, [mockProjectField.key]: mockProjectKey },
          ],
        },
      );
    });

    it("converts tuples of a relation to ObjTuple format", async () => {
      await check(
        {
          title: "Test",
          [mockOwnersFieldKey]: [["user-1", { role: "lead" }], "user-2"],
        },
        {
          title: "Test",
          [mockOwnersFieldKey]: [{ "user-1": { role: "lead" } }, "user-2"],
        },
      );
    });
  });

  describe("values that keep their form when formatted and read back", () => {
    const check = async (
      stored: FieldsetNested,
      schema = mockAttributedRecordSchema,
    ) => {
      const shown = throwIfError(await formatReferences(stored, schema, kg));
      expect(shown).toEqual(stored);
      expect(await normalizeReferences(shown, schema, kg)).toBeOkWith(stored);
    };

    it("keeps a single value with attributes", () =>
      check({ price: [5, { role: "estimate" }] }));

    it("keeps list values with attributes", () =>
      check({ aliases: ["first", ["second", { role: "short" }]] }));

    it("keeps a list of queries that have only filters", () =>
      check(
        { queries: [{ filters: { type: "Task" } }] },
        {
          ...mockRecordSchema,
          fields: {
            ...mockRecordSchema.fields,
            queries: {
              ...mockAliasesField,
              key: "queries" as ConfigKey,
              dataType: "query",
            },
          },
        },
      ));
  });

  describe("normalizeReferencesList", () => {
    const check = async (
      input: FieldsetNested[],
      expected: FieldsetNested[],
    ) => {
      const result = throwIfError(
        await normalizeReferencesList(input, mockRecordSchema, kg),
      );
      expect(result).toEqual(expected);
    };

    it("normalizes references in multiple entities", async () => {
      await check(
        [
          { ...mockTask2Record, [mockProjectField.key]: mockProjectKey },
          { ...mockTask3Record, [mockProjectField.key]: mockProjectKey },
        ],
        [
          { ...mockTask2Record, [mockProjectField.key]: mockProjectUid },
          { ...mockTask3Record, [mockProjectField.key]: mockProjectUid },
        ],
      );
    });
  });

  describe("formatReferencesList", () => {
    const check = async (
      input: FieldsetNested[],
      expected: FieldsetNested[],
    ) => {
      const result = throwIfError(
        await formatReferencesList(input, mockRecordSchema, kg),
      );
      expect(result).toEqual(expected);
    };

    it("formats references in multiple entities", async () => {
      await check(
        [mockTask2Record, mockTask3Record],
        [
          { ...mockTask2Record, [mockProjectField.key]: mockProjectKey },
          { ...mockTask3Record, [mockProjectField.key]: mockProjectKey },
        ],
      );
    });
  });
});
