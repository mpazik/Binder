import { beforeEach, describe, expect, it } from "bun:test";
import {
  type ErrorObject,
  fail,
  isErr,
  objKeys,
  ok,
  okVoid,
  throwIfError,
} from "@binder/utils";
import "@binder/utils/tests";
import type {
  RecordId,
  RecordKey,
  RecordType,
  RecordUid,
} from "./model/record.ts";
import { getTestDatabase } from "./db.mock";
import {
  openKnowledgeGraph,
  type SubscriberErrorContext,
} from "./knowledge-graph.ts";
import type { Database } from "./db.ts";
import { createEntity, fetchEntity, updateEntity } from "./entity-store.ts";
import {
  mockProjectKey,
  mockProjectRecord,
  mockProjectUid,
  mockTask1Key,
  mockTask1Record,
  mockTask1Uid,
  mockTask2Record,
  mockTask2Uid,
  mockTask3Record,
  mockTaskRecord1Updated,
  mockUser2Record,
  mockUser2Uid,
  mockUserRecord,
  mockUserUid,
  NONEXISTENT_NODE_UID,
} from "./model/record.mock.ts";
import {
  mockAuthor,
  mockTransactionInit,
  mockTransactionUpdate,
} from "./model/transaction.mock.ts";
import {
  mockPartnerFieldKey,
  mockRelatedToFieldKey,
  mockTasksFieldKey,
  mockTaskType,
  mockTaskTypeKey,
} from "./model/config.mock.ts";
import {
  type ConfigKey,
  type ConfigUid,
  predefinedFieldKeys,
  type EntityChangesetInput,
  type EntityRef,
  type Fieldset,
  type Filters,
  GENESIS_VERSION,
  type OrderBy,
  type Transaction,
  type TransactionId,
  versionFromTransaction,
} from "./model";
import { applyAndSaveTransaction } from "./transaction-applier.ts";
import { mockRecordSchemaRaw } from "./model/schema.mock.ts";
import type { TransactionInput } from "./model/transaction-input.ts";
import { transactionToInput } from "./model/transaction-input.ts";
import {
  mockAttributedTransactionInitInput,
  mockTransactionInitInput,
  mockTransactionInputUpdate,
} from "./model/transaction-input.mock.ts";

describe("knowledge graph", () => {
  let db: Database;
  let kg: ReturnType<typeof openKnowledgeGraph>;

  beforeEach(async () => {
    db = getTestDatabase();
    kg = openKnowledgeGraph(db);
  });

  describe("setup", () => {
    it("processes transaction input and fetches task records", async () => {
      const transaction = throwIfError(
        await kg.update(mockTransactionInitInput),
      );

      expect(Object.keys(transaction.records)).toEqual([
        mockProjectRecord.uid,
        mockTask1Record.uid,
        mockTask2Record.uid,
      ]);

      const taskResults = throwIfError(
        await kg.search({ filters: { type: "Task" } }),
      );
      expect(taskResults.items).toEqual([mockTask1Record, mockTask2Record]);
    });

    it("includes core fields in record schema", async () => {
      const schema = throwIfError(await kg.getRecordSchema());

      expect(Object.keys(schema.fields)).toEqual(predefinedFieldKeys);
    });

    it("stores a nested file path without defining a field", async () => {
      throwIfError(
        await kg.update({
          author: mockAuthor,
          configs: [{ type: "Type", key: "Page", fields: ["path"] }],
        }),
      );
      const page = {
        type: "Page",
        key: "trip",
        path: "2026 Trips/Łódź/1 Café.md",
      };
      throwIfError(await kg.update({ author: mockAuthor, records: [page] }));

      expect(throwIfError(await kg.fetchEntity("trip"))).toMatchObject(page);
    });

    it("stores and restores structured properties without defining a field", async () => {
      throwIfError(
        await kg.update({
          author: mockAuthor,
          configs: [{ type: "Type", key: "Page", fields: ["properties"] }],
        }),
      );
      const properties = {
        "custom key": { labels: ["007", false], rating: 4.5, comment: null },
      };
      throwIfError(
        await kg.update({
          author: mockAuthor,
          records: [{ type: "Page", key: "trip", properties }],
        }),
      );
      const readProperties = async () =>
        throwIfError(await kg.fetchEntity("trip")).properties;
      expect(await readProperties()).toEqual(properties);

      throwIfError(
        await kg.update({
          author: mockAuthor,
          records: [{ $ref: "trip", properties: { visible: true } }],
        }),
      );
      expect(await readProperties()).toEqual({ visible: true });
      throwIfError(await kg.rollback(1));
      expect(await readProperties()).toEqual(properties);
    });

    it("serializes concurrent updates before they read the graph head", async () => {
      throwIfError(await kg.update(mockTransactionInitInput));

      let releaseFirst!: () => void;
      const firstMayCommit = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let firstEntered!: () => void;
      const firstPrepared = new Promise<void>((resolve) => {
        firstEntered = resolve;
      });
      let secondReachedCommit = false;

      const firstKg = openKnowledgeGraph(db, {
        callbacks: {
          beforeTransaction: async () => {
            firstEntered();
            await firstMayCommit;
            return ok(async () => okVoid);
          },
        },
      });
      const secondKg = openKnowledgeGraph(db, {
        callbacks: {
          beforeTransaction: async () => {
            secondReachedCommit = true;
            return ok(async () => okVoid);
          },
        },
      });

      const firstUpdate = firstKg.update({
        author: "first",
        records: [{ $ref: mockTask1Uid, title: "First update" }],
      });
      await firstPrepared;

      const secondUpdate = secondKg.update({
        author: "second",
        records: [{ $ref: mockTask2Uid, title: "Second update" }],
      });
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(secondReachedCommit).toBe(false);
      releaseFirst();

      const [firstTransaction, secondTransaction] = await Promise.all([
        firstUpdate,
        secondUpdate,
      ]).then((results) => results.map(throwIfError));

      expect(firstTransaction.id).toBe(2 as TransactionId);
      expect(secondTransaction.id).toBe(3 as TransactionId);
      expect(secondTransaction.previous).toBe(firstTransaction.hash);
    });
  });

  describe("with data", () => {
    beforeEach(async () => {
      await db.transaction(async (tx) => {
        throwIfError(await applyAndSaveTransaction(tx, mockTransactionInit));
      });
    });

    const checkSearch = async (
      query: Parameters<typeof kg.search>[0],
      expectedItems: Fieldset[],
      namespace?: Parameters<typeof kg.search>[1],
    ) => {
      const result = throwIfError(await kg.search(query, namespace));
      expect(result.items).toEqual(expectedItems);
    };

    describe("fetchEntity", () => {
      beforeEach(async () => {
        await db.transaction(async (tx) => {
          await createEntity(tx, "record", mockProjectRecord);
          await createEntity(tx, "record", mockTask2Record);
          await createEntity(tx, "record", mockTask3Record);
        });
      });

      const checkFetch = async (
        identifier: Parameters<typeof kg.fetchEntity>[0],
        expected: Fieldset,
        includes?: Parameters<typeof kg.fetchEntity>[1],
        namespace?: Parameters<typeof kg.fetchEntity>[2],
      ) => {
        const result = throwIfError(
          await kg.fetchEntity(identifier, includes, namespace),
        );
        expect(result).toEqual(expected);
      };

      it("fetches record by id", () =>
        checkFetch(mockTask1Record.id, mockTask1Record));

      it("fetches record by uid", () =>
        checkFetch(mockTask1Uid, mockTask1Record));

      it("fetches record by key", () =>
        checkFetch(mockTask1Key, mockTask1Record));

      it("returns error when record doesn't exist", async () => {
        expect(await kg.fetchEntity(NONEXISTENT_NODE_UID)).toBeErr();
      });

      it("returns uid without expansion for relationship includes", () =>
        checkFetch(
          mockTask2Record.uid,
          { uid: mockTask2Record.uid, project: mockProjectRecord.uid },
          { uid: true, project: true },
        ));

      it("applies field selection with includes", () =>
        checkFetch(
          mockTask2Record.uid,
          {
            title: mockTask2Record.title,
            project: { title: mockProjectRecord.title },
          },
          { title: true, project: { includes: { title: true } } },
        ));

      it("applies field selection with two levels of nested includes", async () => {
        await db.transaction(async (tx) => {
          await createEntity(tx, "record", mockUserRecord);
          await updateEntity(tx, "record", mockTask2Record.uid, {
            assignedTo: mockUserRecord.uid,
          });
        });

        await checkFetch(
          mockProjectRecord.uid,
          {
            title: mockProjectRecord.title,
            tasks: [
              {
                title: mockTask2Record.title,
                assignedTo: {
                  uid: mockUserRecord.uid,
                  name: mockUserRecord.name,
                },
              },
            ],
          },
          {
            title: true,
            tasks: {
              filters: { uid: mockTask2Record.uid },
              includes: {
                title: true,
                assignedTo: { uid: true, name: true },
              },
            },
          },
        );
      });

      it("fetches config by uid", () =>
        checkFetch(mockTaskType.uid, mockTaskType, undefined, "config"));

      it("fetches config by key", () =>
        checkFetch(mockTaskTypeKey as any, mockTaskType, undefined, "config"));

      it("returns error when config doesn't exist", async () => {
        expect(
          await kg.fetchEntity(
            NONEXISTENT_NODE_UID as ConfigUid,
            undefined,
            "config",
          ),
        ).toBeErr();
      });
    });

    describe("update", () => {
      it("processes and applies transaction", async () => {
        let savedTransaction: Transaction | undefined;
        const kgWithCallback = openKnowledgeGraph(db, {
          callbacks: {
            beforeCommit: async (tx: Transaction) => {
              savedTransaction = tx;
              return okVoid;
            },
          },
        });

        const returnedTransaction = throwIfError(
          await kgWithCallback.update(mockTransactionInputUpdate),
        );
        expect(returnedTransaction).toEqual(mockTransactionUpdate);

        const updatedRecord = await db.transaction(async (tx) =>
          throwIfError(await fetchEntity(tx, "record", mockTask1Uid)),
        );

        expect(updatedRecord).toEqual(mockTaskRecord1Updated);
        expect(savedTransaction).toEqual(mockTransactionUpdate);
      });

      it("rolls back entity changes when a callback rejects the commit", async () => {
        const kgWithCallback = openKnowledgeGraph(db, {
          callbacks: {
            beforeCommit: async () => fail("commit-rejected", "Rejected"),
          },
        });

        expect(
          await kgWithCallback.update(mockTransactionInputUpdate),
        ).toBeErrWithKey("commit-rejected");
        expect(throwIfError(await kg.fetchEntity(mockTask1Uid))).toEqual(
          mockTask1Record,
        );
        expect(throwIfError(await kg.version()).id).toBe(1 as TransactionId);
      });

      it("repeated update with the same previous hash fails with the transaction that is already saved", async () => {
        const previous = throwIfError(await kg.version()).hash;
        const saved = throwIfError(
          await kg.update(mockTransactionInputUpdate, { previous }),
        );

        const repeated = await kg.update(mockTransactionInputUpdate, {
          previous,
        });

        expect(repeated).toBeErrWithKey("version-mismatch");
        if (isErr(repeated))
          expect(repeated.error.data).toEqual({ transaction: saved });
        expect(throwIfError(await kg.version()).id).toBe(saved.id);
      });
    });

    describe("lists that start with a change kind", () => {
      const cases: [situation: string, tags: string[]][] = [
        ["match a replacement", ["set", "b"]],
        ["match a replacement of an earlier value", ["set", "b", "c"]],
        ["match a removal", ["clear", "b"]],
        ["start like a removal but are longer", ["clear", "b", "c"]],
        ["start like list edits", ["seq", "b"]],
        ["start like list edits but are longer", ["seq", "b", "c"]],
        ["start like an attribute edit", ["patch", "b"]],
        ["start like an edit of one list item", ["patch", "b", "c"]],
        ["start like text edits", ["diff", "b"]],
        ["start like text edits but are longer", ["diff", "b", "c"]],
      ];
      const fetchTags = async (uid: RecordUid) =>
        throwIfError(await kg.fetchEntity(uid)).tags;

      it.each(cases)(
        "new record with tags that %s keeps them after undo and redo",
        async (_, tags) => {
          const transaction = throwIfError(
            await kg.update({
              author: mockAuthor,
              records: [{ type: mockTaskTypeKey, title: "Lists", tags }],
            }),
          );
          const uid = objKeys(transaction.records)[0]!;
          expect(await fetchTags(uid)).toEqual(tags);

          throwIfError(await kg.rollback(1));
          expect(await kg.fetchEntity(uid)).toBeErr();

          throwIfError(await kg.apply(transaction));
          expect(await fetchTags(uid)).toEqual(tags);
        },
      );

      it.each(cases)(
        "undo of a later update brings back tags that %s",
        async (_, tags) => {
          const update = async (tags: string[]) =>
            throwIfError(
              await kg.update({
                author: mockAuthor,
                records: [
                  { $ref: mockTask1Uid, tags },
                  { $ref: mockTask2Uid, tags },
                ],
              }),
            );
          const checkTags = async (expected: string[]) => {
            expect(await fetchTags(mockTask1Uid)).toEqual(expected);
            expect(await fetchTags(mockTask2Uid)).toEqual(expected);
          };
          await update(tags);
          await checkTags(tags);

          await update(["other"]);
          await checkTags(["other"]);

          throwIfError(await kg.rollback(1));
          await checkTags(tags);

          throwIfError(await kg.rollback(1));
          expect(await fetchTags(mockTask1Uid)).toEqual(mockTask1Record.tags);
        },
      );
    });

    describe("process", () => {
      const defineTypeInput: TransactionInput = {
        author: mockAuthor,
        configs: [
          {
            key: "Memo" as ConfigKey,
            type: "Type" as ConfigKey,
            name: "Memo",
            fields: ["title"],
          },
        ],
      };
      const createRecordInput: TransactionInput = {
        author: mockAuthor,
        records: [{ type: "Memo" as RecordType, title: "Remember" }],
      };

      it("Record of a type defined by an earlier input is accepted", async () => {
        const transactions = throwIfError(
          await kg.process([defineTypeInput, createRecordInput]),
        );

        expect(transactions.map((t) => t.id)).toEqual([
          2 as TransactionId,
          3 as TransactionId,
        ]);
        expect(transactions[1]!.previous).toBe(transactions[0]!.hash);
      });

      it("Record of a type defined only by a later input is rejected", async () => {
        const result = await kg.process([createRecordInput, defineTypeInput]);

        expect(result).toBeErr();
      });

      it("persists nothing", async () => {
        throwIfError(await kg.process([defineTypeInput, createRecordInput]));

        expect(throwIfError(await kg.version()).id).toBe(1 as TransactionId);
        expect(
          throwIfError(await kg.getRecordSchema()).types["Memo"],
        ).toBeUndefined();
        expect(await kg.update(createRecordInput)).toBeErr();
      });
    });

    describe("search", () => {
      beforeEach(async () => {
        await db.transaction(async (tx) => {
          await createEntity(tx, "record", mockProjectRecord);
          await createEntity(tx, "record", mockTask2Record);
          await createEntity(tx, "record", mockTask3Record);
        });
      });

      it("returns all records without filters", async () => {
        const result = throwIfError(await kg.search({}));

        expect(result.items).toEqual([
          mockTask1Record,
          mockProjectRecord,
          mockTask2Record,
          mockTask3Record,
        ]);
        expect(result.pagination).toMatchObject({ hasNext: false });
      });

      it("filters numeric identities by an inclusive range", () =>
        checkSearch({ filters: { id: { op: "range", value: [3, 4] } } }, [
          mockTask2Record,
          mockTask3Record,
        ]));

      it("combines a range with other fields", () =>
        checkSearch(
          {
            filters: {
              type: "Task",
              id: { op: "range", value: [2, { value: 4, inclusive: false }] },
            },
          },
          [mockTask2Record],
        ));

      it("rejects numeric range endpoints for a date field", async () => {
        expect(
          await kg.search({
            filters: { dueDate: { op: "range", value: [3, 9] } },
          }),
        ).toBeErrWithKey("invalid-filter-value");
      });

      it("reads a number filter as the text of a text field", async () => {
        const numberTitled = {
          ...mockTask3Record,
          id: 9 as RecordId,
          uid: "_numberTitle" as RecordUid,
          key: "task-number-title" as RecordKey,
          title: "2026",
        };
        await db.transaction(async (tx) => {
          await createEntity(tx, "record", numberTitled);
        });

        await checkSearch({ filters: { title: 2026 } }, [numberTitled]);
        await checkSearch(
          { filters: { title: { op: "in", value: [2025, 2026] } } },
          [numberTitled],
        );
      });

      it("filters by type", () =>
        checkSearch({ filters: { type: "Task" } }, [
          mockTask1Record,
          mockTask2Record,
          mockTask3Record,
        ]));

      it("filters by type using array shorthand", () =>
        checkSearch({ filters: { type: ["Task", "Project"] } }, [
          mockTask1Record,
          mockProjectRecord,
          mockTask2Record,
          mockTask3Record,
        ]));

      it("filters relation fields by key", () =>
        checkSearch({ filters: { type: "Task", project: mockProjectKey } }, [
          mockTask2Record,
          mockTask3Record,
        ]));

      it("filters by $text across text fields", () =>
        checkSearch({ filters: { $text: "authentication" } }, [
          mockTask1Record,
        ]));

      it("combines $text with regular filters", () =>
        checkSearch({ filters: { $text: "schema", type: "Task" } }, [
          mockTask2Record,
        ]));

      it("rejects filters with invalid field names", async () => {
        expect(
          await kg.search({ filters: { InvalidField: "value" } }),
        ).toBeErrWithKey("invalid_filter_field");
      });

      it("returns error when relation filter key does not resolve", async () => {
        const result = await kg.search({
          filters: { type: "Task", project: "missing-project" },
        });

        expect(result).toBeErrWithKey("invalid-filter-value");
        if (isErr(result)) {
          expect(result.error.message).toContain("project");
          expect(result.error.message).toContain("missing-project");
        }
      });

      it("respects pagination limit", async () => {
        const result = throwIfError(
          await kg.search({ pagination: { limit: 2 } }),
        );

        expect(result.items).toEqual([mockTask1Record, mockProjectRecord]);
        expect(result.pagination).toMatchObject({ hasNext: true });
      });

      it("searches config namespace when specified", async () => {
        const result = throwIfError(
          await kg.search({ filters: { type: "Type" } }, "config"),
        );
        expect(result.items.map((it) => it.key)).toEqual(
          Object.keys(mockRecordSchemaRaw.types),
        );
      });

      it("returns relation uid without expansion when includes is true", () =>
        checkSearch(
          {
            filters: { type: "Task", key: mockTask2Record.key },
            includes: { project: true },
          },
          [{ project: mockProjectRecord.uid }],
        ));

      it("expands relation with nested includes", () =>
        checkSearch(
          {
            filters: { type: "Task", key: mockTask2Record.key },
            includes: { project: { uid: true, title: true } },
          },
          [
            {
              project: {
                uid: mockProjectRecord.uid,
                title: mockProjectRecord.title,
              },
            },
          ],
        ));

      it("returns relation uids for inverse relationship with boolean include", () =>
        checkSearch(
          {
            filters: { type: "Project" },
            includes: { [mockTasksFieldKey]: true },
          },
          [
            {
              [mockTasksFieldKey]: [mockTask2Record.uid, mockTask3Record.uid],
            },
          ],
        ));

      it("expands inverse relationship with nested includes", () =>
        checkSearch(
          {
            filters: { type: "Project" },
            includes: { [mockTasksFieldKey]: { uid: true, title: true } },
          },
          [
            {
              [mockTasksFieldKey]: [
                { uid: mockTask2Record.uid, title: mockTask2Record.title },
                { uid: mockTask3Record.uid, title: mockTask3Record.title },
              ],
            },
          ],
        ));

      it("applies a numeric range inside a filters-only include", () =>
        checkSearch(
          {
            filters: { type: "Project" },
            includes: {
              [mockTasksFieldKey]: {
                filters: {
                  id: {
                    op: "range",
                    value: [3, { value: 4, inclusive: false }],
                  },
                },
              },
            },
          },
          [{ [mockTasksFieldKey]: [mockTask2Uid] }],
        ));

      it("collapses filters-only include on inverse relation to filtered uids", () =>
        checkSearch(
          {
            filters: { type: "Project" },
            includes: {
              [mockTasksFieldKey]: { filters: { status: "active" } },
            },
          },
          [{ [mockTasksFieldKey]: [mockTask3Record.uid] }],
        ));

      it("collapses filters-only include on forward relation to matching uid", () =>
        checkSearch(
          {
            filters: { key: mockTask2Record.key },
            includes: { project: { filters: { status: "active" } } },
          },
          [{ project: mockProjectRecord.uid }],
        ));

      it("omits forward relation refs filtered out by filters-only include", () =>
        checkSearch(
          {
            filters: { key: mockTask2Record.key },
            includes: { project: { filters: { status: "archived" } } },
          },
          [{}],
        ));

      it("applies field selection with includes", () =>
        checkSearch(
          {
            filters: { type: "Task", key: mockTask2Record.key },
            includes: { title: true, project: { uid: true, title: true } },
          },
          [
            {
              title: mockTask2Record.title,
              project: {
                uid: mockProjectRecord.uid,
                title: mockProjectRecord.title,
              },
            },
          ],
        ));

      it("applies field selection with two levels of nested includes", async () => {
        await db.transaction(async (tx) => {
          await createEntity(tx, "record", mockUserRecord);
          await updateEntity(tx, "record", mockTask2Record.uid, {
            assignedTo: mockUserRecord.uid,
          });
        });

        await checkSearch(
          {
            filters: { type: "Project" },
            includes: {
              title: true,
              tasks: {
                filters: { uid: mockTask2Record.uid },
                includes: {
                  title: true,
                  assignedTo: { uid: true, name: true },
                },
              },
            },
          },
          [
            {
              title: mockProjectRecord.title,
              tasks: [
                {
                  title: mockTask2Record.title,
                  assignedTo: {
                    uid: mockUserRecord.uid,
                    name: mockUserRecord.name,
                  },
                },
              ],
            },
          ],
        );
      });
    });

    describe("inverse queries", () => {
      describe("one-to-one", () => {
        beforeEach(async () => {
          await db.transaction(async (tx) => {
            await createEntity(tx, "record", {
              ...mockUserRecord,
              [mockPartnerFieldKey]: mockUser2Uid,
            });
            await createEntity(tx, "record", {
              ...mockUser2Record,
              [mockPartnerFieldKey]: mockUserUid,
            });
          });
        });

        it("resolves 1:1 inverse as single entity, not array", () =>
          checkSearch(
            {
              filters: { uid: mockUserUid },
              includes: { [mockPartnerFieldKey]: { uid: true, name: true } },
            },
            [
              {
                [mockPartnerFieldKey]: {
                  uid: mockUser2Record.uid,
                  name: mockUser2Record.name,
                },
              },
            ],
          ));

        it("resolves 1:1 inverse from the other side", () =>
          checkSearch(
            {
              filters: { uid: mockUser2Uid },
              includes: { [mockPartnerFieldKey]: { uid: true, name: true } },
            },
            [
              {
                [mockPartnerFieldKey]: {
                  uid: mockUserRecord.uid,
                  name: mockUserRecord.name,
                },
              },
            ],
          ));
      });

      describe("many-to-many", () => {
        beforeEach(async () => {
          await db.transaction(async (tx) => {
            await createEntity(tx, "record", mockProjectRecord);
            await createEntity(tx, "record", mockTask2Record);
            await createEntity(tx, "record", mockTask3Record);
            await updateEntity(tx, "record", mockTask2Uid, {
              [mockRelatedToFieldKey]: [mockTask1Uid],
            });
          });
        });

        it("resolves M:M via inverse query", () =>
          checkSearch(
            {
              filters: { uid: mockTask1Uid },
              includes: { [mockRelatedToFieldKey]: { uid: true, title: true } },
            },
            [
              {
                [mockRelatedToFieldKey]: [
                  { uid: mockTask2Record.uid, title: mockTask2Record.title },
                ],
              },
            ],
          ));

        it("returns empty for entity nobody links to", () =>
          checkSearch(
            {
              filters: { uid: mockTask3Record.uid },
              includes: { [mockRelatedToFieldKey]: { uid: true, title: true } },
            },
            [{ [mockRelatedToFieldKey]: [] }],
          ));

        it("omits self-inverse M:M field for boolean include when no matches", () =>
          checkSearch(
            {
              filters: { uid: mockTask3Record.uid },
              includes: { [mockRelatedToFieldKey]: true },
            },
            [{}],
          ));

        it("resolves stored forward links on the declaring entity", () =>
          checkSearch(
            {
              filters: { uid: mockTask2Uid },
              includes: { [mockRelatedToFieldKey]: { uid: true, title: true } },
            },
            [
              {
                [mockRelatedToFieldKey]: [
                  { uid: mockTask1Record.uid, title: mockTask1Record.title },
                ],
              },
            ],
          ));

        it("merges forward and inverse links for self-inverse M:M", async () => {
          // task2 -> task1 (forward, from beforeEach)
          // now also task3 -> task2 (so task2 has both forward and inverse)
          await db.transaction(async (tx) => {
            await updateEntity(tx, "record", mockTask3Record.uid, {
              [mockRelatedToFieldKey]: [mockTask2Uid],
            });
          });

          await checkSearch(
            {
              filters: { uid: mockTask2Uid },
              includes: { [mockRelatedToFieldKey]: { uid: true, title: true } },
            },
            [
              {
                [mockRelatedToFieldKey]: expect.arrayContaining([
                  { uid: mockTask1Record.uid, title: mockTask1Record.title },
                  { uid: mockTask3Record.uid, title: mockTask3Record.title },
                ]),
              },
            ],
          );
        });
      });
    });

    describe("rollback", () => {
      it("reverts changes", async () => {
        throwIfError(await kg.update(mockTransactionInputUpdate));
        const updatedRecord = throwIfError(await kg.fetchEntity(mockTask1Uid));
        expect(updatedRecord).toEqual(mockTaskRecord1Updated);

        throwIfError(await kg.rollback(1));

        const rolledBackRecord = throwIfError(
          await kg.fetchEntity(mockTask1Uid),
        );
        expect(rolledBackRecord).toEqual(mockTask1Record);
      });

      it("reverts changes with explicit version", async () => {
        throwIfError(await kg.update(mockTransactionInputUpdate));
        const version = throwIfError(await kg.version());
        const updatedRecord = throwIfError(await kg.fetchEntity(mockTask1Uid));
        expect(updatedRecord).toEqual(mockTaskRecord1Updated);

        throwIfError(await kg.rollback(1, version.id));

        const rolledBackRecord = throwIfError(
          await kg.fetchEntity(mockTask1Uid),
        );
        expect(rolledBackRecord).toEqual(mockTask1Record);
      });

      it("restores a list changed by positional inserts and value removes", async () => {
        const before = ["a", "b", "c", "d", "e", "f"];
        const after = ["a", "b2", "c", "d2", "e", "f2", "g"];
        const fetchTags = async () =>
          throwIfError(await kg.fetchEntity(mockTask1Uid)).tags;
        throwIfError(
          await kg.update({
            author: mockAuthor,
            records: [{ $ref: mockTask1Uid, tags: before }],
          }),
        );
        const transaction = throwIfError(
          await kg.update({
            author: mockAuthor,
            records: [
              {
                $ref: mockTask1Uid,
                tags: [
                  ["insert", "b2", 1],
                  ["insert", "d2", 4],
                  ["insert", "f2", 7],
                  ["insert", "g"],
                  ["remove", "b"],
                  ["remove", "d"],
                  ["remove", "f"],
                ],
              },
            ],
          }),
        );
        expect(await fetchTags()).toEqual(after);

        throwIfError(await kg.rollback(1));
        expect(await fetchTags()).toEqual(before);

        throwIfError(await kg.apply(transaction));
        expect(await fetchTags()).toEqual(after);
      });

      it("restores the order of a list after a value remove", async () => {
        throwIfError(
          await kg.update({
            author: mockAuthor,
            records: [{ $ref: mockTask1Uid, tags: [["remove", "urgent"]] }],
          }),
        );

        throwIfError(await kg.rollback(1));

        expect(throwIfError(await kg.fetchEntity(mockTask1Uid))).toEqual(
          mockTask1Record,
        );
      });

      it("restores a deleted entity with its fields and list order", async () => {
        throwIfError(
          await kg.update({
            author: mockAuthor,
            records: [{ $ref: mockTask1Uid, $delete: true }],
          }),
        );

        throwIfError(await kg.rollback(1));

        expect(throwIfError(await kg.fetchEntity(mockTask1Uid))).toEqual(
          mockTask1Record,
        );
      });

      it("returns error when version mismatches", async () => {
        throwIfError(await kg.update(mockTransactionInputUpdate));

        const result = await kg.rollback(1, mockTransactionInit.id);

        expect(result).toBeErrWithKey("version-mismatch");
      });
    });
  });

  describe("field attributes", () => {
    const role = { role: "lead" };
    const projectLink = [mockProjectUid, role];

    beforeEach(async () => {
      throwIfError(await kg.update(mockAttributedTransactionInitInput));
    });

    const update = (fields: Fieldset, ref: EntityRef = mockTask1Uid) =>
      kg.update({
        author: mockAuthor,
        records: [{ $ref: ref, ...fields } as EntityChangesetInput<"record">],
      });
    const updateConfig = (ref: string, fields: Fieldset) =>
      kg.update({
        author: mockAuthor,
        configs: [{ $ref: ref, ...fields } as EntityChangesetInput<"config">],
      });
    const save = async (fields: Fieldset, ref?: EntityRef) =>
      throwIfError(await update(fields, ref));
    const fetchRecord = async (ref: EntityRef = mockTask1Uid) =>
      throwIfError(await kg.fetchEntity(ref));
    const checkFound = async (
      filters: Filters,
      expected: RecordUid[],
      orderBy?: OrderBy,
    ) => {
      const { items } = throwIfError(await kg.search({ filters, orderBy }));
      expect(items.map(({ uid }) => uid)).toEqual(expected);
    };

    describe("update", () => {
      it("undo of a patch clears the attribute of the same equal value", async () => {
        await save({ aliases: ["a", "b", "a"] });
        const before = await fetchRecord();

        await save({ aliases: ["patch", "a", role, 2] });
        expect(await fetchRecord()).toEqual({
          ...before,
          aliases: ["a", "b", ["a", role]],
        });

        throwIfError(await kg.rollback(1));
        expect(await fetchRecord()).toEqual(before);
      });

      it("refuses an ambiguous replacement and restores both links on undo of deletion", async () => {
        await save({
          relatedTo: [
            [mockTask2Uid, { role: "a" }],
            [mockTask2Uid, { role: "b" }],
          ],
        });
        const before = await fetchRecord();
        const inverse = await fetchRecord(mockTask2Uid);
        expect(inverse.relatedTo).toEqual([mockTask1Uid, mockTask1Uid]);

        expect(
          await update({ relatedTo: [mockTask1Uid] }, mockTask2Uid),
        ).toBeErrWithKey("invalid-field-edit");
        expect(await fetchRecord()).toEqual(before);
        expect(await fetchRecord(mockTask2Uid)).toEqual(inverse);

        await save({ $delete: true }, mockTask2Uid);
        expect(await kg.fetchEntity(mockTask2Uid)).toBeErrWithKey(
          "entity-not-found",
        );
        expect((await fetchRecord()).relatedTo).toBeUndefined();
        throwIfError(await kg.rollback(1));
        expect(await fetchRecord()).toEqual(before);
        expect(await fetchRecord(mockTask2Uid)).toEqual(inverse);
      });

      it("mirrors the number of links across inserts and replacements", async () => {
        await save({ relatedTo: [mockTask2Uid] });
        await save({ relatedTo: ["insert", [mockTask2Uid, role]] });
        expect((await fetchRecord(mockTask2Uid)).relatedTo).toEqual([
          mockTask1Uid,
          mockTask1Uid,
        ]);

        await save({ relatedTo: [mockTask2Uid] });
        expect((await fetchRecord(mockTask2Uid)).relatedTo).toEqual([
          mockTask1Uid,
        ]);

        await save({ relatedTo: [mockTask2Uid, [mockTask2Uid, role]] });
        expect((await fetchRecord(mockTask2Uid)).relatedTo).toEqual([
          mockTask1Uid,
          mockTask1Uid,
        ]);
        await save({ relatedTo: [] }, mockTask2Uid);
        expect((await fetchRecord()).relatedTo).toBeUndefined();
      });

      it("undo after the linked records are deleted restores the links with their roles", async () => {
        await save({
          project: projectLink,
          relatedTo: [
            [mockTask2Uid, { role: "a" }],
            [mockTask2Uid, { role: "b" }],
          ],
        });
        const before = await fetchRecord();

        throwIfError(
          await kg.update({
            author: mockAuthor,
            records: [
              { $ref: mockProjectUid, $delete: true },
              { $ref: mockTask2Uid, $delete: true },
            ],
          }),
        );
        expect(await fetchRecord()).toEqual(mockTask1Record);

        throwIfError(await kg.rollback(1));
        expect(await fetchRecord()).toEqual(before);
      });

      it("new title sent together with an invalid rank is refused and not saved", async () => {
        expect(
          await update({ title: "Changed", aliases: [["a", { rank: "x" }]] }),
        ).toBeErr();
        expect(await fetchRecord()).toEqual(mockTask1Record);
      });

      it("stored attributes can be removed after the field stops declaring them", async () => {
        await save({ aliases: [["rating", role], "title"] });
        throwIfError(await updateConfig("aliases", { attributes: [] }));

        await save({ aliases: ["remove", ["rating", role]] });
        expect(await fetchRecord()).toMatchObject({ aliases: ["title"] });
      });
    });

    describe("search", () => {
      it("finds a value before and after a patch", async () => {
        await save({ aliases: ["title", "rating"] });
        await checkFound({ aliases: "rating" }, [mockTask1Uid]);

        await save({ aliases: ["patch", "rating", role] });
        await checkFound({ aliases: "rating" }, [mockTask1Uid]);
      });

      it("finds a value after the field stops declaring attributes", async () => {
        await save({ aliases: [["rating", role]] });
        throwIfError(await updateConfig("aliases", { attributes: [] }));
        await checkFound({ aliases: "rating" }, [mockTask1Uid]);
      });

      it("project key finds the tasks that link to it, with and without a role", async () => {
        await save({ project: projectLink });
        await checkFound({ project: mockProjectKey }, [
          mockTask1Uid,
          mockTask2Uid,
        ]);
      });

      it("key of an owner with a role finds the task", async () => {
        await save({ owners: [projectLink] });
        await checkFound({ owners: mockProjectKey }, [mockTask1Uid]);
      });

      it("price with a role is sorted by its number", async () => {
        await save({ price: [10, role] });
        await save({ price: 9 }, mockTask2Uid);
        await checkFound(
          { type: "Task" },
          [mockTask2Uid, mockTask1Uid],
          ["price"],
        );
      });

      it("alias with a role is sorted by its text", async () => {
        await save({ aliases: [["b", role]] });
        await save({ aliases: ["a"] }, mockTask2Uid);
        await checkFound(
          { type: "Task" },
          [mockTask1Uid, mockTask2Uid],
          ["!aliases"],
        );
      });

      it("title of a project linked with a role is included", async () => {
        await save({ project: projectLink });
        const { items } = throwIfError(
          await kg.search({
            filters: { uid: mockTask1Uid },
            includes: { project: { title: true } },
          }),
        );
        expect(items).toEqual([
          { project: { title: mockProjectRecord.title } },
        ]);
      });

      it("project lists the tasks that link to it, with and without a role", async () => {
        await save({ project: projectLink });
        expect(
          await kg.fetchEntity(mockProjectUid, { tasks: true }),
        ).toBeOkWith({ tasks: [mockTask1Uid, mockTask2Uid] });
      });
    });

    describe("replay", () => {
      it("history with attribute edits gives the same record and hash in an empty graph", async () => {
        await save({
          aliases: ["a", ["b", role], "a"],
          email: ["set", role],
        });
        await save({ aliases: ["patch", "a", { rank: 1 }, 2] });
        await save({
          aliases: ["patch", "b", { role: null }],
          email: ["patch", "set", { role: "editor" }],
        });
        const last = await save({
          aliases: ["remove", null, 0],
          price: [5, role],
        });
        const record = await fetchRecord();
        expect(record).toEqual({
          ...mockTask1Record,
          aliases: ["b", ["a", { rank: 1 }]],
          email: ["set", { role: "editor" }],
          price: [5, role],
        });

        const replica = openKnowledgeGraph(getTestDatabase());
        for (let id = 1; id <= last.id; id++) {
          const saved = throwIfError(
            await kg.fetchTransaction(id as TransactionId),
          );
          throwIfError(await replica.apply(JSON.parse(JSON.stringify(saved))));
        }
        expect(await replica.fetchEntity(mockTask1Uid)).toBeOkWith(record);
        expect(throwIfError(await replica.version()).hash).toBe(last.hash);
      });

      it("saved transaction gives the same record when it is sent again as input", async () => {
        await save({ aliases: ["a", "b", "a"], email: "x" });
        const transaction = await save({
          aliases: ["patch", "a", role, 2],
          email: ["patch", "x", role],
        });
        const expected = await fetchRecord();

        throwIfError(await kg.rollback(1));
        throwIfError(await kg.update(transactionToInput(transaction)));
        expect(await fetchRecord()).toEqual(expected);
      });
    });

    describe("rules of a field in a type", () => {
      const createWithoutTags = () =>
        kg.update({
          author: mockAuthor,
          records: [{ type: mockTaskTypeKey, title: "New" }],
        });

      it("task without tags is refused until the rule that requires them is cleared", async () => {
        const patchRule = async (rule: Fieldset) =>
          throwIfError(
            await updateConfig(mockTaskTypeKey, {
              fields: ["patch", "tags", rule],
            }),
          );
        await patchRule({ required: true });
        expect(await createWithoutTags()).toBeErr();

        await patchRule({ required: null });
        expect(await createWithoutTags()).toBeOk();
      });

      it("rejects a rule that does not exist", async () =>
        expect(
          await updateConfig(mockTaskTypeKey, {
            fields: ["patch", "tags", { unknown: 1 }],
          }),
        ).toBeErr());
    });
  });

  describe("version", () => {
    it("returns correct version for empty knowledge graph", async () => {
      const result = throwIfError(await kg.version());

      expect(result).toEqual(GENESIS_VERSION);
    });

    it("returns version before and after update", async () => {
      throwIfError(await kg.apply(mockTransactionInit));

      const result = throwIfError(await kg.version());
      expect(result).toEqual(versionFromTransaction(mockTransactionInit));

      throwIfError(await kg.update(mockTransactionInputUpdate));

      const updatedResult = throwIfError(await kg.version());
      expect(updatedResult).toEqual(
        versionFromTransaction(mockTransactionUpdate),
      );
    });
  });

  describe("subscriptions", () => {
    it("notifies onCommit, afterCommit callback, then onTransaction on update", async () => {
      const calls: string[] = [];
      const kgWithCallbacks = openKnowledgeGraph(db, {
        callbacks: {
          afterCommit: async () => {
            calls.push("afterCommit");
          },
        },
      });
      kgWithCallbacks.onCommit(undefined, () => {
        calls.push("onCommit");
      });
      kgWithCallbacks.onTransaction(undefined, () => {
        calls.push("onTransaction");
      });

      throwIfError(await kgWithCallbacks.update(mockTransactionInitInput));

      expect(calls).toEqual(["onCommit", "afterCommit", "onTransaction"]);
    });

    it("fires onCommit with the transaction on apply", async () => {
      const seen: Transaction[] = [];
      kg.onCommit(undefined, (tx) => {
        seen.push(tx);
      });

      const [transaction] = throwIfError(
        await kg.process([mockTransactionInitInput]),
      );
      throwIfError(await kg.apply(transaction!));

      expect(seen).toEqual([transaction!]);
    });

    it("fires neither commit nor transaction subscription on rollback", async () => {
      throwIfError(await kg.update(mockTransactionInitInput));
      const calls: string[] = [];
      kg.onCommit(undefined, () => {
        calls.push("commit");
      });
      kg.onTransaction(undefined, () => {
        calls.push("transaction");
      });

      throwIfError(await kg.rollback(1));

      expect(calls).toEqual([]);
    });

    it("fires onRollback before the afterRollback callback", async () => {
      const calls: string[] = [];
      const kgWithCallbacks = openKnowledgeGraph(db, {
        callbacks: {
          afterRollback: async () => {
            calls.push("afterRollback");
          },
        },
      });
      const init = throwIfError(
        await kgWithCallbacks.update(mockTransactionInitInput),
      );
      kgWithCallbacks.onRollback(undefined, () => {
        calls.push("onRollback");
      });

      throwIfError(await kgWithCallbacks.rollback(1));

      expect(calls).toEqual(["onRollback", "afterRollback"]);
      expect(init.id).toBe(mockTransactionInit.id);
    });

    it("fires onRollback with reverted transactions newest-first and count", async () => {
      throwIfError(await kg.update(mockTransactionInitInput));
      const update = throwIfError(await kg.update(mockTransactionInputUpdate));
      let seen: { transactions: Transaction[]; count: number } | null = null;
      kg.onRollback(undefined, (transactions, count) => {
        seen = { transactions, count };
      });

      throwIfError(await kg.rollback(1));

      expect(seen).not.toBeNull();
      expect(seen!.count).toBe(1);
      expect(seen!.transactions.map((t) => t.id)).toEqual([update.id]);
    });

    it("skips onCommit handlers whose filter rejects", async () => {
      const calls: string[] = [];
      kg.onCommit(
        () => false,
        () => {
          calls.push("rejected");
        },
      );
      kg.onCommit(
        () => true,
        () => {
          calls.push("accepted");
        },
      );

      throwIfError(await kg.update(mockTransactionInitInput));

      expect(calls).toEqual(["accepted"]);
    });

    it("stops notifying after unsubscribe", async () => {
      const calls: string[] = [];
      const unsubscribe = kg.onCommit(undefined, () => {
        calls.push("called");
      });
      unsubscribe();

      throwIfError(await kg.update(mockTransactionInitInput));

      expect(calls).toEqual([]);
    });

    describe("subscriber errors", () => {
      let reported: { error: ErrorObject; context: SubscriberErrorContext }[];
      let kgWithReporter: ReturnType<typeof openKnowledgeGraph>;

      beforeEach(() => {
        reported = [];
        kgWithReporter = openKnowledgeGraph(db, {
          onSubscriberError: (error, context) =>
            reported.push({ error, context }),
        });
      });

      it("reports failed onCommit handler and still commits", async () => {
        const calls: string[] = [];
        kgWithReporter.onCommit(
          undefined,
          () => fail("journal-append-failed", "disk full"),
          "journal",
        );
        kgWithReporter.onCommit(undefined, () => {
          calls.push("second");
        });

        const transaction = throwIfError(
          await kgWithReporter.update(mockTransactionInitInput),
        );

        expect(calls).toEqual(["second"]);
        expect(reported).toEqual([
          {
            error: expect.objectContaining({ key: "journal-append-failed" }),
            context: {
              event: "commit",
              transactionId: transaction.id,
              subscriber: "journal",
            },
          },
        ]);
      });

      it("reports rejected onTransaction handler without a name", async () => {
        kgWithReporter.onTransaction(undefined, () =>
          Promise.reject(new Error("boom")),
        );

        const transaction = throwIfError(
          await kgWithReporter.update(mockTransactionInitInput),
        );

        expect(reported).toEqual([
          {
            error: expect.objectContaining({ message: "boom" }),
            context: { event: "transaction", transactionId: transaction.id },
          },
        ]);
      });

      it("reports a failed onRollback handler without aborting the rollback", async () => {
        const init = throwIfError(
          await kgWithReporter.update(mockTransactionInitInput),
        );
        kgWithReporter.onRollback(
          undefined,
          () => fail("journal-trim-failed", "disk full"),
          "journal",
        );

        throwIfError(await kgWithReporter.rollback(1));

        expect(throwIfError(await kgWithReporter.version())).toEqual(
          GENESIS_VERSION,
        );
        expect(reported).toEqual([
          {
            error: expect.objectContaining({ key: "journal-trim-failed" }),
            context: {
              event: "rollback",
              transactionId: init.id,
              subscriber: "journal",
            },
          },
        ]);
      });
    });
  });

  describe("default source", () => {
    it("stamps the kg source on update() when the input omits one", async () => {
      const kgWithSource = openKnowledgeGraph(db, { source: "script-x" });

      const tx = throwIfError(
        await kgWithSource.update(mockTransactionInitInput),
      );

      expect(tx.source).toBe("script-x");
    });

    it("keeps an explicit per-input source over the kg default", async () => {
      const kgWithSource = openKnowledgeGraph(db, { source: "script-x" });

      const tx = throwIfError(
        await kgWithSource.update({
          ...mockTransactionInitInput,
          source: "explicit",
        }),
      );

      expect(tx.source).toBe("explicit");
    });

    it("stamps the kg source on process() too", async () => {
      const kgWithSource = openKnowledgeGraph(db, { source: "script-x" });

      const [tx] = throwIfError(
        await kgWithSource.process([mockTransactionInitInput]),
      );

      expect(tx!.source).toBe("script-x");
    });

    it("never stamps apply() — a replayed transaction keeps its own source", async () => {
      const [built] = throwIfError(
        await kg.process([mockTransactionInitInput]),
      );
      expect(built!.source).toBeUndefined();

      const kgWithSource = openKnowledgeGraph(db, { source: "script-x" });
      const applied = throwIfError(await kgWithSource.apply(built!));

      expect(applied.source).toBeUndefined();
    });
  });
});
