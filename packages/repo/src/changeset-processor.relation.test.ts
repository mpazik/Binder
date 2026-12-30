import { beforeEach, describe, expect, it } from "bun:test";
import { omit, throwIfError, throwIfValue } from "@binder/utils";
import "@binder/utils/tests";
import {
  mockProjectKey,
  mockProjectRecord,
  mockProjectUid,
  mockTask1Record,
  mockTask1Uid,
  mockTask2Record,
  mockTask2Uid,
  mockTask3Record,
  mockTask3Uid,
  mockTaskWithOwnersRecord,
  mockTaskWithOwnersUid,
  mockUser2Record,
  mockUser2Uid,
  mockUserRecord,
  mockUserUid,
} from "./model/record.mock.ts";
import { getTestDatabase, insertConfig, insertRecord } from "./db.mock.ts";
import { type Database } from "./db.ts";
import { processChangesetInput } from "./changeset-processor";
import {
  type ConfigKey,
  coreConfigSchema,
  type EntitiesChangeset,
  type EntityChangesetInput,
  type EntityId,
  type Fieldset,
  fieldSystemType,
  GENESIS_ENTITY_ID,
  type NamespaceEditable,
  type RecordKey,
  type RecordUid,
} from "./model";
import { createEntity, fetchEntityFieldset } from "./entity-store.ts";
import { applyChangeset as applyChangesetToDb } from "./changeset-applier.ts";
import { saveTransaction } from "./transaction-store.ts";
import { mockTransactionInit } from "./model/transaction.mock.ts";
import { mockRecordSchema } from "./model/schema.mock.ts";
import {
  mockAssignedToFieldKey,
  mockPartnerFieldKey,
  mockProjectFieldKey,
  mockProjectTypeKey,
  mockRelatedToFieldKey,
  mockTasksFieldKey,
  mockTaskType,
  mockTaskTypeKey,
  mockTeamTypeKey,
  mockUserTypeKey,
} from "./model/config.mock.ts";

describe("changeset processor relations", () => {
  let db: Database;

  beforeEach(() => {
    db = getTestDatabase();
  });

  const process = async (
    inputs: EntityChangesetInput<NamespaceEditable>[],
    namespace: NamespaceEditable = "record",
  ) => {
    const schema = namespace === "config" ? coreConfigSchema : mockRecordSchema;
    return db.transaction(async (tx) =>
      processChangesetInput(tx, namespace, inputs, schema, GENESIS_ENTITY_ID),
    );
  };

  const checkErrors = async (
    inputs: EntityChangesetInput<NamespaceEditable>[],
    expectedErrors: object[],
    namespace?: NamespaceEditable,
  ) => {
    const result = await process(inputs, namespace);
    expect(result).toBeErrWithKey("changeset-input-process-failed");
    const error = throwIfValue(result);
    expect((error.data as { errors: object[] }).errors).toEqual(expectedErrors);
  };

  const checkSuccess = async (
    inputs: EntityChangesetInput<NamespaceEditable>[],
    namespace?: NamespaceEditable,
  ) => {
    const result = await process(inputs, namespace);
    expect(result).toBeOk();
  };

  const setup = async (...entities: Fieldset[]) => {
    await db.transaction(async (tx) => {
      for (const entity of entities) {
        await createEntity(tx, "record", entity);
      }
      await saveTransaction(tx, mockTransactionInit);
    });
  };

  describe("delete", () => {
    it("creates deletion changeset for record entity", async () => {
      await insertRecord(db, mockTask1Record);

      const result = throwIfError(
        await process([{ uid: mockTask1Uid, $delete: true }]),
      );

      expect(result).toEqual({
        [mockTask1Uid]: {
          id: ["clear", mockTask1Record.id],
          uid: ["clear", mockTask1Record.uid],
          key: ["clear", mockTask1Record.key],
          type: ["clear", mockTask1Record.type],
          title: ["clear", mockTask1Record.title],
          description: ["clear", mockTask1Record.description],
          status: ["clear", mockTask1Record.status],
          priority: ["clear", mockTask1Record.priority],
          tags: [
            "seq",
            [
              ["remove", "urgent", 0],
              ["remove", "important", 0],
            ],
          ],
        },
      });
    });

    it("creates deletion changeset for config entity", async () => {
      await insertConfig(db, mockTaskType);

      const result = throwIfError(
        await process([{ uid: mockTaskType.uid, $delete: true }], "config"),
      );

      expect(result).toEqual({
        [mockTaskTypeKey]: {
          id: ["clear", mockTaskType.id],
          uid: ["clear", mockTaskType.uid],
          key: ["clear", mockTaskType.key],
          type: ["clear", mockTaskType.type],
          name: ["clear", mockTaskType.name],
          description: ["clear", mockTaskType.description],
          fields: ["seq", mockTaskType.fields.map((f) => ["remove", f, 0])],
        },
      });
    });

    it("returns error when deleting non-existent entity", async () => {
      const result = await process([
        { uid: "_nonexistent" as RecordUid, $delete: true },
      ]);
      expect(result).toBeErr();
    });

    it("clears relation fields on deleted entity", async () => {
      await setup(mockProjectRecord, mockTask3Record);

      const result = throwIfError(
        await process([{ uid: mockTask3Uid, $delete: true }]),
      );

      expect(result[mockTask3Uid]).toMatchObject({
        [mockProjectFieldKey]: ["clear", mockProjectUid],
      });
    });

    it("cleans up non-inverse incoming single-value references", async () => {
      const taskWithAssignee = {
        ...omit(mockTask1Record, ["tags"]),
        [mockAssignedToFieldKey]: mockUserUid,
      };
      await setup(mockUserRecord, taskWithAssignee);

      const result = throwIfError(
        await process([{ uid: mockUserUid, $delete: true }]),
      );

      expect(result[mockTask1Uid]).toEqual({
        [mockAssignedToFieldKey]: ["clear", mockUserUid],
      });
    });

    it("cleans up non-inverse incoming multi-value references", async () => {
      const teamRecord = {
        id: 100 as EntityId,
        uid: mockTaskWithOwnersUid,
        type: mockTeamTypeKey,
        members: [mockUserUid],
      };
      await setup(mockUserRecord, teamRecord);

      const result = throwIfError(
        await process([{ uid: mockUserUid, $delete: true }]),
      );

      expect(result[mockTaskWithOwnersUid]).toEqual({
        members: ["seq", [["remove", mockUserUid, 0]]],
      });
    });

    it("does not double-clean inverse relation fields", async () => {
      const task1WithRelated = {
        ...omit(mockTask1Record, ["tags"]),
        [mockRelatedToFieldKey]: [mockTask2Uid],
      } as Fieldset;
      const task2WithRelated = {
        ...omit(mockTask2Record, ["project"]),
        [mockRelatedToFieldKey]: [mockTask1Uid],
      } as Fieldset;
      await setup(task1WithRelated, task2WithRelated);

      const result = throwIfError(
        await process([{ uid: mockTask1Uid, $delete: true }]),
      );

      expect(result[mockTask2Uid]).toEqual({
        [mockRelatedToFieldKey]: ["seq", [["remove", mockTask1Uid, 0]]],
      });
    });
  });

  describe("relation key resolution", () => {
    const mockUserKey = "user-rick" as RecordKey;
    const mockUserWithKey = { ...mockUserRecord, key: mockUserKey };
    const mockTeamRecord = {
      id: 100 as EntityId,
      uid: mockTaskWithOwnersUid,
      type: mockTeamTypeKey,
      members: [],
    };

    const check = async (
      inputs: EntityChangesetInput<"record">[],
      expectedField: string,
      expectedValue: unknown,
    ) => {
      const result = throwIfError(await process(inputs));
      const recordUids = Object.keys(result) as RecordUid[];
      const recordChangeset = result[recordUids[0]!];

      expect(recordChangeset[expectedField]).toEqual(expectedValue as any);
    };

    it("resolves relation keys to UIDs in record changesets", async () => {
      await setup(mockProjectRecord);
      await check(
        [{ type: mockTaskTypeKey, title: "Task", project: mockProjectKey }],
        "project",
        mockProjectRecord.uid,
      );
    });

    it("resolves relation keys to UIDs in array relation fields", async () => {
      await setup(mockUserWithKey);
      await check(
        [{ type: mockTeamTypeKey, members: [mockUserKey] }],
        "members",
        [mockUserUid],
      );
    });

    it("resolves relation keys in list mutation insert", async () => {
      await setup(mockUserWithKey, mockTeamRecord);
      await check(
        [{ uid: mockTaskWithOwnersUid, members: [["insert", mockUserKey]] }],
        "members",
        ["seq", [["insert", mockUserUid, 0]]],
      );
    });

    it("resolves relation keys in tuple format with attributes", async () => {
      await setup(mockUserWithKey, mockTeamRecord);
      await check(
        [
          {
            uid: mockTaskWithOwnersUid,
            members: [["insert", [mockUserKey, { role: "admin" }]]],
          },
        ],
        "members",
        ["seq", [["insert", [mockUserUid, { role: "admin" }], 0]]],
      );
    });

    it("resolves intra-batch keys in single relation field", async () => {
      const result = throwIfError(
        await process([
          {
            type: mockProjectTypeKey,
            key: mockProjectKey,
            title: "Project",
          },
          { type: mockTaskTypeKey, title: "Task", project: mockProjectKey },
        ]),
      );

      const projectChangeset = Object.values(result).find(
        (cs) => cs.key === mockProjectKey,
      );
      const taskChangeset = Object.values(result).find(
        (cs) => cs.title === "Task",
      );

      expect(taskChangeset!.project).toBe(projectChangeset!.uid);
    });

    it("resolves intra-batch keys in array relation field", async () => {
      const result = throwIfError(
        await process([
          { type: mockUserTypeKey, key: mockUserKey, name: "Alice" },
          { type: mockTeamTypeKey, members: [mockUserKey] },
        ]),
      );

      const userChangeset = Object.values(result).find(
        (cs) => cs.key === mockUserKey,
      );
      const teamChangeset = Object.values(result).find(
        (cs) => cs.type === mockTeamTypeKey,
      );

      expect(teamChangeset!.members).toEqual([userChangeset!.uid as RecordUid]);
    });
  });

  describe("inverse relations", () => {
    const task2Unlinked = omit(mockTask2Record, ["project"]);
    const task3Unlinked = omit(mockTask3Record, ["project"]);
    const task1WithRelated = {
      ...mockTask1Record,
      [mockRelatedToFieldKey]: [mockTask2Uid],
    } as Fieldset;
    const task2WithRelated = {
      ...mockTask2Record,
      [mockRelatedToFieldKey]: [mockTask1Uid],
    } as Fieldset;

    const checkInverseExpansion = async (
      entities: Fieldset[],
      input: EntityChangesetInput<"record">,
      expected: EntitiesChangeset<"record">,
    ) => {
      await setup(...entities);
      const result = throwIfError(await process([input]));
      expect(result).toEqual(expected);
    };

    const applyAndCommit = async (changeset: EntitiesChangeset<"record">) => {
      await db.transaction(async (tx) => {
        for (const [ref, fieldChangeset] of Object.entries(changeset)) {
          throwIfError(
            await applyChangesetToDb(
              tx,
              "record",
              ref as RecordUid,
              fieldChangeset,
            ),
          );
        }
        await saveTransaction(tx, mockTransactionInit);
      });
    };

    const getField = async (uid: RecordUid, field: string) =>
      db.transaction(async (tx) => {
        const result = throwIfError(
          await fetchEntityFieldset(tx, "record", uid, [field]),
        );
        return result[field];
      });

    const findChangeset = (
      result: EntitiesChangeset<"record">,
      predicate: (changeset: Record<string, unknown>) => boolean,
    ) => {
      const changeset = Object.values(result).find(predicate)!;
      const uid = Object.keys(result).find(
        (recordUid) => result[recordUid as RecordUid] === changeset,
      ) as RecordUid;
      return { changeset, uid };
    };

    describe("one-to-many", () => {
      const otherProjectUid = "_projOther0" as RecordUid;
      const otherProject = {
        ...mockProjectRecord,
        id: 10 as EntityId,
        uid: otherProjectUid,
        key: "other-project" as RecordKey,
        title: "Other Project",
      };

      it("translates remove mutation to direct field update", () =>
        checkInverseExpansion(
          [mockProjectRecord, mockTask2Record],
          {
            uid: mockProjectUid,
            [mockTasksFieldKey]: [["remove", mockTask2Uid]],
          },
          {
            [mockTask2Uid]: {
              [mockProjectFieldKey]: ["set", null, mockProjectUid],
            },
          },
        ));

      it("translates insert mutation to direct field update", () =>
        checkInverseExpansion(
          [mockProjectRecord, task2Unlinked],
          {
            uid: mockProjectUid,
            [mockTasksFieldKey]: [["insert", mockTask2Uid]],
          },
          {
            [mockTask2Uid]: {
              [mockProjectFieldKey]: ["set", mockProjectUid],
            },
          },
        ));

      it("translates insert when target already has different parent", () =>
        checkInverseExpansion(
          [mockProjectRecord, otherProject, mockTask2Record],
          {
            uid: otherProjectUid,
            [mockTasksFieldKey]: [["insert", mockTask2Uid]],
          },
          {
            [mockTask2Uid]: {
              [mockProjectFieldKey]: ["set", otherProjectUid, mockProjectUid],
            },
          },
        ));

      it("handles mixed insert and remove mutations", () =>
        checkInverseExpansion(
          [mockProjectRecord, mockTask2Record, task3Unlinked],
          {
            uid: mockProjectUid,
            [mockTasksFieldKey]: [
              ["remove", mockTask2Uid],
              ["insert", mockTask3Uid],
            ],
          },
          {
            [mockTask2Uid]: {
              [mockProjectFieldKey]: ["set", null, mockProjectUid],
            },
            [mockTask3Uid]: {
              [mockProjectFieldKey]: ["set", mockProjectUid],
            },
          },
        ));

      it("strips inverse field from parent changeset while keeping other fields", async () => {
        await setup(mockProjectRecord, task2Unlinked);
        const result = throwIfError(
          await process([
            {
              uid: mockProjectUid,
              title: "Updated Project Title",
              [mockTasksFieldKey]: [["insert", mockTask2Uid]],
            },
          ]),
        );
        expect(result[mockProjectUid]).toEqual({
          title: ["set", "Updated Project Title", mockProjectRecord.title],
        });
        expect(result[mockTask2Uid]).toEqual({
          [mockProjectFieldKey]: ["set", mockProjectUid],
        });
      });

      it("produces no parent changeset when only inverse field is updated", async () => {
        await setup(mockProjectRecord, task2Unlinked);
        const result = throwIfError(
          await process([
            {
              uid: mockProjectUid,
              [mockTasksFieldKey]: [["insert", mockTask2Uid]],
            },
          ]),
        );
        expect(result[mockProjectUid]).toBeUndefined();
        expect(result[mockTask2Uid]).toBeDefined();
      });

      it("creates new entity and updates child direct fields", async () => {
        await setup(task2Unlinked);
        const result = throwIfError(
          await process([
            {
              type: mockProjectTypeKey,
              title: "New Project",
              [mockTasksFieldKey]: [["insert", mockTask2Uid]],
            },
          ]),
        );

        const { changeset: projectChangeset, uid: projectUid } = findChangeset(
          result,
          (changeset) => changeset.title === "New Project",
        );

        expect(projectChangeset[mockTasksFieldKey]).toBeUndefined();
        expect(result[mockTask2Uid]).toEqual({
          [mockProjectFieldKey]: ["set", projectUid],
        });
      });
    });

    describe("one-to-one", () => {
      const user3Uid = "_userBirdP0" as RecordUid;
      const user4Uid = "_userSqunch" as RecordUid;
      const userWithPartner = {
        ...mockUserRecord,
        [mockPartnerFieldKey]: mockUser2Uid,
      } as Fieldset;
      const user2WithPartner = {
        ...mockUser2Record,
        [mockPartnerFieldKey]: mockUserUid,
      } as Fieldset;

      const createUser = (
        id: EntityId,
        uid: RecordUid,
        name: string,
        partner?: RecordUid,
      ) =>
        ({
          ...mockUser2Record,
          id,
          uid,
          name,
          ...(partner ? { [mockPartnerFieldKey]: partner } : {}),
        }) as Fieldset;

      const checkDisplacement = (
        result: EntitiesChangeset<"record">,
        sourceUid: RecordUid,
      ) => {
        expect(result[mockUser2Uid]).toEqual({
          [mockPartnerFieldKey]: ["set", sourceUid, mockUserUid],
        });
        expect(result[mockUserUid]).toEqual({
          [mockPartnerFieldKey]: ["set", null, mockUser2Uid],
        });
      };

      it("setting field generates inverse set on target", () =>
        checkInverseExpansion(
          [mockUserRecord, mockUser2Record],
          {
            uid: mockUserUid,
            [mockPartnerFieldKey]: mockUser2Uid,
          },
          {
            [mockUserUid]: {
              [mockPartnerFieldKey]: ["set", mockUser2Uid],
            },
            [mockUser2Uid]: {
              [mockPartnerFieldKey]: ["set", mockUserUid],
            },
          },
        ));

      it("clearing field clears inverse on old target", () =>
        checkInverseExpansion(
          [userWithPartner, user2WithPartner],
          {
            uid: mockUserUid,
            [mockPartnerFieldKey]: null,
          },
          {
            [mockUserUid]: {
              [mockPartnerFieldKey]: ["set", null, mockUser2Uid],
            },
            [mockUser2Uid]: {
              [mockPartnerFieldKey]: ["set", null, mockUserUid],
            },
          },
        ));

      it("replacing field updates both old and new targets", async () => {
        await setup(
          userWithPartner,
          user2WithPartner,
          createUser(7 as EntityId, user3Uid, "Birdperson"),
        );
        const result = throwIfError(
          await process([
            { uid: mockUserUid, [mockPartnerFieldKey]: user3Uid },
          ]),
        );

        expect(result).toEqual({
          [mockUserUid]: {
            [mockPartnerFieldKey]: ["set", user3Uid, mockUser2Uid],
          },
          [user3Uid]: {
            [mockPartnerFieldKey]: ["set", mockUserUid],
          },
          [mockUser2Uid]: {
            [mockPartnerFieldKey]: ["set", null, mockUserUid],
          },
        });
      });

      describe("displacement", () => {
        it("creating entity that displaces existing inverse clears displaced entity", async () => {
          await setup(userWithPartner, user2WithPartner);

          const result = throwIfError(
            await process([
              {
                type: mockUserTypeKey,
                uid: user3Uid,
                name: "Birdperson",
                [mockPartnerFieldKey]: mockUser2Uid,
              },
            ]),
          );

          checkDisplacement(result, user3Uid);
        });

        it("updating field that displaces target inverse clears displaced entity", async () => {
          await setup(
            userWithPartner,
            user2WithPartner,
            createUser(7 as EntityId, user3Uid, "Birdperson"),
          );

          const result = throwIfError(
            await process([
              { uid: user3Uid, [mockPartnerFieldKey]: mockUser2Uid },
            ]),
          );

          checkDisplacement(result, user3Uid);
        });

        it("displacement changeset applies and produces consistent state", async () => {
          await setup(
            userWithPartner,
            user2WithPartner,
            createUser(7 as EntityId, user3Uid, "Birdperson"),
          );

          const result = throwIfError(
            await process([
              { uid: user3Uid, [mockPartnerFieldKey]: mockUser2Uid },
            ]),
          );
          await applyAndCommit(result);

          expect(await getField(user3Uid, mockPartnerFieldKey)).toBe(
            mockUser2Uid,
          );
          expect(await getField(mockUser2Uid, mockPartnerFieldKey)).toBe(
            user3Uid,
          );
          expect(
            await getField(mockUserUid, mockPartnerFieldKey),
          ).toBeUndefined();
        });
      });

      describe("inconsistent state recovery", () => {
        it("clearing field on entity with inconsistent inverse succeeds", async () => {
          await setup(
            {
              ...mockUserRecord,
              [mockPartnerFieldKey]: mockUser2Uid,
            } as Fieldset,
            {
              ...mockUser2Record,
              [mockPartnerFieldKey]: user3Uid,
            } as Fieldset,
            createUser(7 as EntityId, user3Uid, "Birdperson", mockUser2Uid),
          );

          const result = throwIfError(
            await process([{ uid: mockUserUid, [mockPartnerFieldKey]: null }]),
          );

          expect(result).toEqual({
            [mockUserUid]: {
              [mockPartnerFieldKey]: ["set", null, mockUser2Uid],
            },
          });

          await applyAndCommit(result);
          expect(
            await getField(mockUserUid, mockPartnerFieldKey),
          ).toBeUndefined();
          expect(await getField(mockUser2Uid, mockPartnerFieldKey)).toBe(
            user3Uid,
          );
          expect(await getField(user3Uid, mockPartnerFieldKey)).toBe(
            mockUser2Uid,
          );
        });

        it("replacing field on entity with inconsistent inverse succeeds", async () => {
          await setup(
            {
              ...mockUserRecord,
              [mockPartnerFieldKey]: mockUser2Uid,
            } as Fieldset,
            {
              ...mockUser2Record,
              [mockPartnerFieldKey]: user3Uid,
            } as Fieldset,
            createUser(7 as EntityId, user3Uid, "Birdperson", mockUser2Uid),
            createUser(8 as EntityId, user4Uid, "Squanchy"),
          );

          const result = throwIfError(
            await process([
              { uid: mockUserUid, [mockPartnerFieldKey]: user4Uid },
            ]),
          );

          await applyAndCommit(result);
          expect(await getField(mockUserUid, mockPartnerFieldKey)).toBe(
            user4Uid,
          );
          expect(await getField(user4Uid, mockPartnerFieldKey)).toBe(
            mockUserUid,
          );
          expect(await getField(mockUser2Uid, mockPartnerFieldKey)).toBe(
            user3Uid,
          );
          expect(await getField(user3Uid, mockPartnerFieldKey)).toBe(
            mockUser2Uid,
          );
        });
      });
    });

    describe("many-to-many", () => {
      it("insert generates insert on inverse side", () =>
        checkInverseExpansion(
          [mockTask1Record, mockTask3Record],
          {
            uid: mockTask1Uid,
            [mockRelatedToFieldKey]: [["insert", mockTask3Uid]],
          },
          {
            [mockTask1Uid]: {
              [mockRelatedToFieldKey]: ["seq", [["insert", mockTask3Uid, 0]]],
            },
            [mockTask3Uid]: {
              [mockRelatedToFieldKey]: ["seq", [["insert", mockTask1Uid]]],
            },
          },
        ));

      it("remove generates remove on inverse side", () =>
        checkInverseExpansion(
          [task1WithRelated, task2WithRelated],
          {
            uid: mockTask1Uid,
            [mockRelatedToFieldKey]: [["remove", mockTask2Uid]],
          },
          {
            [mockTask1Uid]: {
              [mockRelatedToFieldKey]: ["seq", [["remove", mockTask2Uid, 0]]],
            },
            [mockTask2Uid]: {
              [mockRelatedToFieldKey]: ["seq", [["remove", mockTask1Uid, 0]]],
            },
          },
        ));

      it("mixed insert and remove mirrors to inverse side", () =>
        checkInverseExpansion(
          [task1WithRelated, task2WithRelated, mockTask3Record],
          {
            uid: mockTask1Uid,
            [mockRelatedToFieldKey]: [
              ["remove", mockTask2Uid],
              ["insert", mockTask3Uid],
            ],
          },
          {
            [mockTask1Uid]: {
              [mockRelatedToFieldKey]: [
                "seq",
                [
                  ["remove", mockTask2Uid, 0],
                  ["insert", mockTask3Uid, 0],
                ],
              ],
            },
            [mockTask2Uid]: {
              [mockRelatedToFieldKey]: ["seq", [["remove", mockTask1Uid, 0]]],
            },
            [mockTask3Uid]: {
              [mockRelatedToFieldKey]: ["seq", [["insert", mockTask1Uid]]],
            },
          },
        ));
    });

    describe("intra-batch", () => {
      it("1:M - insert referencing new entity in same batch", async () => {
        const result = throwIfError(
          await process([
            {
              type: mockTaskTypeKey,
              key: "new-task" as RecordKey,
              title: "New Task",
            },
            {
              type: mockProjectTypeKey,
              title: "New Project",
              [mockTasksFieldKey]: [["insert", "new-task"]],
            },
          ]),
        );

        const { uid: taskUid } = findChangeset(
          result,
          (changeset) => changeset.key === "new-task",
        );
        const { changeset: projectChangeset, uid: projectUid } = findChangeset(
          result,
          (changeset) => changeset.title === "New Project",
        );

        expect(projectChangeset[mockTasksFieldKey]).toBeUndefined();
        expect(result[taskUid]).toMatchObject({
          [mockProjectFieldKey]: ["set", projectUid],
        });
      });

      it("1:1 - setting field on new entity referencing another new entity", async () => {
        const result = throwIfError(
          await process([
            {
              type: mockUserTypeKey,
              key: "user-a" as RecordKey,
              name: "Alice",
            },
            {
              type: mockUserTypeKey,
              key: "user-b" as RecordKey,
              name: "Bob",
              [mockPartnerFieldKey]: "user-a",
            },
          ]),
        );

        const { uid: userAUid } = findChangeset(
          result,
          (changeset) => changeset.key === "user-a",
        );
        const { changeset: userBChangeset, uid: userBUid } = findChangeset(
          result,
          (changeset) => changeset.key === "user-b",
        );

        expect(userBChangeset[mockPartnerFieldKey]).toBe(userAUid);
        expect(result[userAUid]).toMatchObject({
          [mockPartnerFieldKey]: ["set", userBUid],
        });
      });

      it("M:M - insert referencing new entity in same batch", async () => {
        const result = throwIfError(
          await process([
            {
              type: mockTaskTypeKey,
              key: "task-a" as RecordKey,
              title: "Task A",
            },
            {
              type: mockTaskTypeKey,
              key: "task-b" as RecordKey,
              title: "Task B",
              [mockRelatedToFieldKey]: [["insert", "task-a"]],
            },
          ]),
        );

        const { uid: taskAUid } = findChangeset(
          result,
          (changeset) => changeset.key === "task-a",
        );
        const { changeset: taskBChangeset, uid: taskBUid } = findChangeset(
          result,
          (changeset) => changeset.key === "task-b",
        );

        expect(taskBChangeset[mockRelatedToFieldKey]).toEqual([
          "seq",
          [["insert", taskAUid, 0]],
        ]);
        expect(result[taskAUid]).toMatchObject({
          [mockRelatedToFieldKey]: ["seq", [["insert", taskBUid]]],
        });
      });
    });

    describe("set change on declaring side", () => {
      describe("many-to-many self-inverse", () => {
        it("creating entity with raw array populates target inverse", async () => {
          await setup(mockTask1Record);
          const result = throwIfError(
            await process([
              {
                type: mockTaskTypeKey,
                key: "task-new" as RecordKey,
                title: "New",
                [mockRelatedToFieldKey]: [mockTask1Uid],
              },
            ]),
          );
          const { uid: newUid } = findChangeset(
            result,
            (cs) => cs.key === "task-new",
          );
          expect(result[mockTask1Uid]).toEqual({
            [mockRelatedToFieldKey]: ["seq", [["insert", newUid]]],
          });
        });

        it("updating existing entity with raw array populates target inverse", async () => {
          await setup(mockTask1Record, mockTask3Record);
          const result = throwIfError(
            await process([
              {
                uid: mockTask1Uid,
                [mockRelatedToFieldKey]: [mockTask3Uid],
              },
            ]),
          );
          expect(result[mockTask3Uid]).toEqual({
            [mockRelatedToFieldKey]: ["seq", [["insert", mockTask1Uid]]],
          });
        });

        it("replacing array diffs additions and removals on targets", async () => {
          await setup(task1WithRelated, task2WithRelated, mockTask3Record);

          const result = throwIfError(
            await process([
              {
                uid: mockTask1Uid,
                [mockRelatedToFieldKey]: [mockTask3Uid],
              },
            ]),
          );

          expect(result[mockTask2Uid]).toEqual({
            [mockRelatedToFieldKey]: ["seq", [["remove", mockTask1Uid, 0]]],
          });
          expect(result[mockTask3Uid]).toEqual({
            [mockRelatedToFieldKey]: ["seq", [["insert", mockTask1Uid]]],
          });
        });

        it("applied changeset leaves both sides consistent", async () => {
          await setup(mockTask1Record, mockTask3Record);
          const result = throwIfError(
            await process([
              {
                uid: mockTask1Uid,
                [mockRelatedToFieldKey]: [mockTask3Uid],
              },
            ]),
          );
          await applyAndCommit(result);
          expect(await getField(mockTask1Uid, mockRelatedToFieldKey)).toEqual([
            mockTask3Uid,
          ]);
          expect(await getField(mockTask3Uid, mockRelatedToFieldKey)).toEqual([
            mockTask1Uid,
          ]);
        });
      });

      describe("one-to-many", () => {
        it("creating parent with raw array strips many-side and sets child direct field", async () => {
          await setup(task2Unlinked);
          const result = throwIfError(
            await process([
              {
                type: mockProjectTypeKey,
                title: "New Project",
                [mockTasksFieldKey]: [mockTask2Uid],
              },
            ]),
          );

          const { changeset: projectChangeset, uid: projectUid } =
            findChangeset(result, (cs) => cs.title === "New Project");

          expect(projectChangeset[mockTasksFieldKey]).toBeUndefined();
          expect(result[mockTask2Uid]).toEqual({
            [mockProjectFieldKey]: ["set", projectUid],
          });
        });

        it("updating parent with raw array diffs children and strips many-side", async () => {
          await setup(mockProjectRecord, mockTask2Record, task3Unlinked);

          const result = throwIfError(
            await process([
              {
                uid: mockProjectUid,
                [mockTasksFieldKey]: [mockTask3Uid],
              },
            ]),
          );

          expect(result[mockProjectUid]?.[mockTasksFieldKey]).toBeUndefined();
          expect(result[mockTask3Uid]).toEqual({
            [mockProjectFieldKey]: ["set", mockProjectUid],
          });
          expect(result[mockTask2Uid]).toEqual({
            [mockProjectFieldKey]: ["set", null, mockProjectUid],
          });
        });
      });
    });

    describe("links with attributes", () => {
      const role = { role: "lead" };
      const projectLink = [mockProjectUid, role];
      const task2 = { ...mockTask2Record, project: projectLink } as Fieldset;
      const user = {
        ...mockUserRecord,
        [mockPartnerFieldKey]: mockUser2Uid,
      } as Fieldset;
      const user2 = {
        ...mockUser2Record,
        [mockPartnerFieldKey]: mockUserUid,
      } as Fieldset;
      const user3Uid = "_userBirdP0" as RecordUid;
      const user3 = {
        ...mockUser2Record,
        id: 7 as EntityId,
        uid: user3Uid,
        email: "birdperson@example.com",
      };

      const check = async (
        entities: Fieldset[],
        inputs: Fieldset[],
        expected: EntitiesChangeset<"record">,
      ) => {
        await setup(...entities);
        expect(
          await process(inputs as EntityChangesetInput<"record">[]),
        ).toBeOkWith(expected);
      };

      it("patches a single link named by its key", () =>
        check(
          [mockProjectRecord, mockTask2Record],
          [{ uid: mockTask2Uid, project: ["patch", mockProjectKey, role] }],
          { [mockTask2Uid]: { project: ["patch", role] } },
        ));

      it("patches a link in a list named by its key", () =>
        check(
          [task1WithRelated, task2WithRelated],
          [
            {
              uid: mockTask1Uid,
              relatedTo: ["patch", mockTask2Record.key, role],
            },
          ],
          {
            [mockTask1Uid]: {
              relatedTo: ["seq", [["patch", mockTask2Uid, role]]],
            },
          },
        ));

      it("stores a link named by its key with the UID", () =>
        check(
          [mockProjectRecord, task2Unlinked],
          [{ uid: mockTask2Uid, project: [mockProjectKey, role] }],
          { [mockTask2Uid]: { project: ["set", projectLink] } },
        ));

      it("rejects attributes on a list that the linked records store", async () => {
        await setup(mockProjectRecord, task2Unlinked);
        await checkErrors(
          [{ uid: mockProjectUid, tasks: [[mockTask2Uid, role]] }],
          [
            expect.objectContaining({
              message: expect.stringContaining(mockProjectFieldKey),
            }),
          ],
        );
      });

      it("1:M: task linked with a role loses the link when its project removes it", () =>
        check(
          [mockProjectRecord, task2],
          [{ uid: mockProjectUid, tasks: ["remove", mockTask2Uid] }],
          { [mockTask2Uid]: { project: ["set", null, projectLink] } },
        ));

      it("1:M: keeps the attributes of a child that stays in the list", () =>
        check(
          [mockProjectRecord, task2],
          [{ uid: mockProjectUid, tasks: [mockTask2Uid] }],
          {},
        ));

      describe("1:M: role sent with a task that its project also lists", () => {
        const task = { uid: mockTask2Uid, project: projectLink } as Fieldset;
        const project = { uid: mockProjectUid, tasks: [mockTask2Uid] };
        const checkRoleKept = (inputs: Fieldset[]) =>
          check([mockProjectRecord, task2Unlinked], inputs, {
            [mockTask2Uid]: { project: ["set", projectLink] },
          });

        it("is kept when the task comes before the project", () =>
          checkRoleKept([task, project]));

        it("is kept when the project comes before the task", () =>
          checkRoleKept([project, task]));
      });

      describe("1:1: role sent with one of two partners that link to each other", () => {
        const withRole = { uid: mockUserUid, partner: [mockUser2Uid, role] };
        const withoutRole = { uid: mockUser2Uid, partner: mockUserUid };
        const checkRoleKept = (inputs: Fieldset[]) =>
          check([mockUserRecord, mockUser2Record], inputs, {
            [mockUserUid]: { partner: ["set", [mockUser2Uid, role]] },
            [mockUser2Uid]: { partner: ["set", mockUserUid] },
          });

        it("is kept when the partner with the role comes first", () =>
          checkRoleKept([withRole, withoutRole]));

        it("is kept when the partner with the role comes last", () =>
          checkRoleKept([withoutRole, withRole]));
      });

      describe("1:M: task moves to another project when the changes come in the order", () => {
        const otherProjectUid = "_projOther0" as RecordUid;
        const otherProject = {
          ...mockProjectRecord,
          id: 10 as EntityId,
          uid: otherProjectUid,
          key: "other-project" as RecordKey,
        };
        const task = { uid: mockTask2Uid, project: otherProjectUid };
        const oldProject = {
          uid: mockProjectUid,
          tasks: ["remove", mockTask2Uid],
        };
        const newProject = {
          uid: otherProjectUid,
          tasks: ["insert", mockTask2Uid],
        };
        const checkMoved = (inputs: Fieldset[]) =>
          check([mockProjectRecord, mockTask2Record, otherProject], inputs, {
            [mockTask2Uid]: {
              project: ["set", otherProjectUid, mockProjectUid],
            },
          });

        it("task, old project, new project", () =>
          checkMoved([task, oldProject, newProject]));

        it("task, new project, old project", () =>
          checkMoved([task, newProject, oldProject]));

        it("old project, task, new project", () =>
          checkMoved([oldProject, task, newProject]));

        it("old project, new project, task", () =>
          checkMoved([oldProject, newProject, task]));

        it("new project, task, old project", () =>
          checkMoved([newProject, task, oldProject]));

        it("new project, old project, task", () =>
          checkMoved([newProject, oldProject, task]));
      });

      describe("1:1: user moves to another partner when the changes come in the order", () => {
        const movedUser = { uid: mockUserUid, partner: user3Uid };
        const oldPartner = { uid: mockUser2Uid, partner: null };
        const newPartner = { uid: user3Uid, partner: mockUserUid };
        const checkMoved = (inputs: Fieldset[]) =>
          check([user, user2, user3], inputs, {
            [mockUserUid]: { partner: ["set", user3Uid, mockUser2Uid] },
            [mockUser2Uid]: { partner: ["set", null, mockUserUid] },
            [user3Uid]: { partner: ["set", mockUserUid] },
          });

        it("user, old partner, new partner", () =>
          checkMoved([movedUser, oldPartner, newPartner]));

        it("user, new partner, old partner", () =>
          checkMoved([movedUser, newPartner, oldPartner]));

        it("old partner, user, new partner", () =>
          checkMoved([oldPartner, movedUser, newPartner]));

        it("old partner, new partner, user", () =>
          checkMoved([oldPartner, newPartner, movedUser]));

        it("new partner, user, old partner", () =>
          checkMoved([newPartner, movedUser, oldPartner]));

        it("new partner, old partner, user", () =>
          checkMoved([newPartner, oldPartner, movedUser]));
      });

      it("M:M: stores the attributes on one side", () =>
        check(
          [mockTask1Record, mockTask2Record],
          [{ uid: mockTask1Uid, relatedTo: [[mockTask2Uid, role]] }],
          {
            [mockTask1Uid]: { relatedTo: ["set", [[mockTask2Uid, role]]] },
            [mockTask2Uid]: { relatedTo: ["seq", [["insert", mockTask1Uid]]] },
          },
        ));

      it("M:M: removes the link from the side without attributes", () =>
        check(
          [
            { ...mockTask1Record, relatedTo: [[mockTask2Uid, role]] },
            task2WithRelated,
          ],
          [{ uid: mockTask2Uid, relatedTo: ["remove", mockTask1Uid] }],
          {
            [mockTask1Uid]: {
              relatedTo: ["seq", [["remove", [mockTask2Uid, role], 0]]],
            },
            [mockTask2Uid]: {
              relatedTo: ["seq", [["remove", mockTask1Uid, 0]]],
            },
          },
        ));

      describe("M:M: record that is linked twice", () => {
        const twice = [
          [mockTask2Uid, { role: "a" }],
          [mockTask2Uid, { role: "b" }],
        ];
        beforeEach(() =>
          setup(
            { ...mockTask1Record, relatedTo: twice },
            { ...mockTask2Record, relatedTo: [mockTask1Uid, mockTask1Uid] },
          ),
        );

        it("removal of the link on the linked record is refused", async () =>
          expect(
            await process([
              { uid: mockTask2Uid, relatedTo: [["remove", mockTask1Uid]] },
            ]),
          ).toBeErrWithKey("invalid-field-edit"));

        it("deletion of the linked record clears both links to it", async () => {
          await applyAndCommit(
            throwIfError(await process([{ uid: mockTask2Uid, $delete: true }])),
          );
          expect(
            await getField(mockTask1Uid, mockRelatedToFieldKey),
          ).toBeUndefined();
        });
      });

      it("clears a link to a deleted record that has no inverse", () =>
        check(
          [
            mockUserRecord,
            { ...mockTask1Record, assignedTo: [mockUserUid, role] },
            { ...mockTask3Record, owners: [[mockUserUid, role]] },
          ],
          [{ uid: mockUserUid, $delete: true }],
          expect.objectContaining({
            [mockTask1Uid]: { assignedTo: ["clear", [mockUserUid, role]] },
            [mockTask3Uid]: {
              owners: ["seq", [["remove", [mockUserUid, role], 0]]],
            },
          }),
        ));
    });

    describe("delete with broken inverse", () => {
      it("M:M: delete source with dangling forward ref succeeds without asserting", async () => {
        // Broken state: task1.relatesTo=[task2] but task2 has no relatesTo.
        // Deleting task1 must not emit a remove mutation on task2.
        await setup(task1WithRelated, mockTask2Record);

        const result = throwIfError(
          await process([{ uid: mockTask1Uid, $delete: true }]),
        );

        expect(result[mockTask2Uid]).toBeUndefined();
        await applyAndCommit(result);
      });

      it("M:M: deletion clears every occurrence when the inverse has fewer links", async () => {
        await setup(
          {
            ...mockTask1Record,
            relatedTo: [
              [mockTask2Uid, { role: "a" }],
              mockTask3Uid,
              [mockTask2Uid, { role: "b" }],
            ],
          },
          task2WithRelated,
          mockTask3Record,
        );
        await applyAndCommit(
          throwIfError(await process([{ uid: mockTask2Uid, $delete: true }])),
        );
        expect(await getField(mockTask1Uid, mockRelatedToFieldKey)).toEqual([
          mockTask3Uid,
        ]);
      });

      it("M:M: delete target of dangling ref cleans up source-side ref", async () => {
        // Broken state: task1.relatesTo=[task2], task2 has no relatesTo.
        // Deleting task2 should leave task1.relatesTo empty.
        await setup(task1WithRelated, mockTask2Record);

        const result = throwIfError(
          await process([{ uid: mockTask2Uid, $delete: true }]),
        );
        await applyAndCommit(result);

        expect(
          await getField(mockTask1Uid, mockRelatedToFieldKey),
        ).toBeUndefined();
      });

      it("1:M: delete parent with wrongly-stored many-side succeeds without asserting", async () => {
        // Broken state: project.tasks=[task2] stored (shouldn't be — tasks has
        // inverseOf). task2.project=undefined. Deleting the project must not
        // emit a phantom "set null" on task2.project.
        const projectWithTasks = {
          ...mockProjectRecord,
          [mockTasksFieldKey]: [mockTask2Uid],
        } as Fieldset;
        await setup(projectWithTasks, task2Unlinked);

        const result = throwIfError(
          await process([{ uid: mockProjectUid, $delete: true }]),
        );

        expect(result[mockTask2Uid]).toBeUndefined();
        await applyAndCommit(result);
      });
    });

    describe("end-to-end (AC2)", () => {
      it("M:M: create-then-delete round trips without asserting", async () => {
        await setup(mockTask1Record, mockTask2Record);

        // 1) Write declaring side with raw array — must populate target inverse
        const createResult = throwIfError(
          await process([
            {
              uid: mockTask1Uid,
              [mockRelatedToFieldKey]: [mockTask2Uid],
            },
          ]),
        );
        await applyAndCommit(createResult);

        expect(await getField(mockTask2Uid, mockRelatedToFieldKey)).toEqual([
          mockTask1Uid,
        ]);

        // 2) Delete task1 — the cascade on task2's inverse side must succeed
        const deleteResult = throwIfError(
          await process([{ uid: mockTask1Uid, $delete: true }]),
        );
        await applyAndCommit(deleteResult);

        expect(
          await getField(mockTask2Uid, mockRelatedToFieldKey),
        ).toBeUndefined();
      });
    });
  });

  describe("validation", () => {
    describe("patch", () => {
      beforeEach(async () => {
        await insertRecord(db, mockTaskWithOwnersRecord);
      });

      it("validates patch attrs against field attributes", async () => {
        await checkErrors(
          [
            {
              uid: mockTaskWithOwnersRecord.uid,
              owners: [["patch", "user-1", { role: { nested: 1 } }]],
            },
          ],
          [
            {
              index: 0,
              namespace: "record",
              field: "owners.role",
              message: "Expected string for plaintext, got: object",
            },
          ],
        );
      });

      it("accepts valid patch attrs", async () => {
        await checkSuccess([
          {
            uid: mockTaskWithOwnersRecord.uid,
            owners: [["patch", "user-1", { role: "admin" }]],
          },
        ]);
      });

      it("reads a number patch attr as the text of the attribute field", () =>
        checkSuccess([
          {
            uid: mockTaskWithOwnersRecord.uid,
            owners: [["patch", "user-1", { role: 123 }]],
          },
        ]));

      it("rejects patch attrs not in field attributes", async () => {
        await checkErrors(
          [
            {
              uid: mockTaskWithOwnersRecord.uid,
              owners: [["patch", "user-1", { unknownAttr: "value" }]],
            },
          ],
          [
            {
              index: 0,
              namespace: "record",
              field: "owners.unknownAttr",
              message:
                'field "owners" does not accept the attribute "unknownAttr". Accepted: role',
            },
          ],
        );
      });

      it("validates single patch mutation", async () => {
        await checkErrors(
          [
            {
              uid: mockTaskWithOwnersRecord.uid,
              owners: ["patch", "user-1", { role: ["admin"] }],
            },
          ],
          [
            {
              index: 0,
              namespace: "record",
              field: "owners.role",
              message: "Expected string for plaintext, got: object",
            },
          ],
        );
      });
    });

    describe("inverseOf", () => {
      it("accepts inverseOf on single-value relation field (1:1)", () =>
        checkSuccess(
          [
            {
              type: fieldSystemType,
              key: "myParent" as ConfigKey,
              dataType: "relation",
            },
            {
              type: fieldSystemType,
              key: "oneToOneField" as ConfigKey,
              dataType: "relation",
              inverseOf: "myParent",
            },
          ],
          "config",
        ));

      it("rejects inverseOf referencing non-existent field", () =>
        checkErrors(
          [
            {
              type: fieldSystemType,
              key: "badField" as ConfigKey,
              dataType: "relation",
              allowMultiple: true,
              inverseOf: "nonExistentField",
            },
          ],
          [
            {
              index: 0,
              namespace: "config",
              field: "inverseOf",
              message:
                'inverseOf references non-existent field "nonExistentField"',
            },
          ],
          "config",
        ));

      it("rejects inverseOf referencing non-relation field", () =>
        checkErrors(
          [
            {
              type: fieldSystemType,
              key: "badField" as ConfigKey,
              dataType: "relation",
              allowMultiple: true,
              inverseOf: "name",
            },
          ],
          [
            {
              index: 0,
              namespace: "config",
              field: "inverseOf",
              message:
                'inverseOf must reference a relation field, but "name" has dataType "plaintext"',
            },
          ],
          "config",
        ));

      it("rejects single-value inverseOf referencing allowMultiple field", () =>
        checkErrors(
          [
            {
              type: fieldSystemType,
              key: "myChildren" as ConfigKey,
              dataType: "relation",
              allowMultiple: true,
              inverseOf: "myParent",
            },
            {
              type: fieldSystemType,
              key: "myParent" as ConfigKey,
              dataType: "relation",
            },
            {
              type: fieldSystemType,
              key: "badField" as ConfigKey,
              dataType: "relation",
              inverseOf: "myChildren",
            },
          ],
          [
            {
              index: 2,
              namespace: "config",
              field: "inverseOf",
              message:
                'inverseOf on a single-value field cannot reference an allowMultiple field "myChildren". Place inverseOf on the allowMultiple side instead.',
            },
          ],
          "config",
        ));

      it("rejects inverseOf when target points to a different field", () =>
        checkErrors(
          [
            {
              type: fieldSystemType,
              key: "myParent" as ConfigKey,
              dataType: "relation",
            },
            {
              type: fieldSystemType,
              key: "myChildren" as ConfigKey,
              dataType: "relation",
              allowMultiple: true,
              inverseOf: "myParent",
            },
            {
              type: fieldSystemType,
              key: "sideA" as ConfigKey,
              dataType: "relation",
              allowMultiple: true,
              inverseOf: "myChildren",
            },
          ],
          [
            {
              index: 2,
              namespace: "config",
              field: "inverseOf",
              message:
                'inverseOf target "myChildren" has inverseOf="myParent" which does not point back to "sideA"',
            },
          ],
          "config",
        ));

      it("accepts symmetric self-referential inverseOf (1:1)", () =>
        checkSuccess(
          [
            {
              type: fieldSystemType,
              key: "partner" as ConfigKey,
              dataType: "relation",
              inverseOf: "partner",
            },
          ],
          "config",
        ));

      it("accepts symmetric self-referential inverseOf (M:M)", () =>
        checkSuccess(
          [
            {
              type: fieldSystemType,
              key: "relatedTo" as ConfigKey,
              dataType: "relation",
              allowMultiple: true,
              inverseOf: "relatedTo",
            },
          ],
          "config",
        ));

      it("accepts M:M inverseOf when both sides point to each other", () =>
        checkSuccess(
          [
            {
              type: fieldSystemType,
              key: "linksTo" as ConfigKey,
              dataType: "relation",
              allowMultiple: true,
              inverseOf: "linkedFrom",
            },
            {
              type: fieldSystemType,
              key: "linkedFrom" as ConfigKey,
              dataType: "relation",
              allowMultiple: true,
              inverseOf: "linksTo",
            },
          ],
          "config",
        ));

      it("accepts 1:M inverseOf on allowMultiple field referencing single-value field", () =>
        checkSuccess(
          [
            {
              type: fieldSystemType,
              key: "myParent" as ConfigKey,
              dataType: "relation",
            },
            {
              type: fieldSystemType,
              key: "validInverseField" as ConfigKey,
              dataType: "relation",
              allowMultiple: true,
              inverseOf: "myParent",
            },
          ],
          "config",
        ));
    });
  });
});
