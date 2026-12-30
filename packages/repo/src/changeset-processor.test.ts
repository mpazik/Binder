import { beforeEach, describe, expect, it } from "bun:test";
import {
  type ErrorObject,
  omit,
  throwIfError,
  throwIfValue,
} from "@binder/utils";
import "@binder/utils/tests";
import {
  mockProjectKey,
  mockProjectRecord,
  mockProjectUid,
  mockTask1Key,
  mockTask1Record,
  mockTask1Uid,
  mockUserRecord,
  mockUserUid,
} from "./model/record.mock.ts";
import { mockChangesetUpdateTask1 } from "./model/changeset.mock.ts";
import { computeTextDiff } from "./model/text-diff.ts";
import { getTestDatabase, insertConfig, insertRecord } from "./db.mock.ts";
import { type Database } from "./db.ts";
import { processChangesetInput } from "./changeset-processor";
import {
  applyChangeset,
  type ConfigKey,
  type ConfigType,
  coreConfigSchema,
  type EntityChangesetInput,
  type FieldChangeset,
  type Fieldset,
  fieldSystemType,
  type FieldValue,
  GENESIS_ENTITY_ID,
  inverseChangeset,
  type NamespaceEditable,
  type RecordKey,
  type RecordSchema,
  typeSystemType,
} from "./model";
import {
  mockAttributedRecordSchema,
  mockScoresFieldKey,
} from "./model/attributed-value.mock.ts";
import { mockRecordSchema } from "./model/schema.mock.ts";
import {
  mockFieldKeyEmail,
  mockNotExistingRecordTypeKey,
  mockPriorityField,
  mockPriceFieldKey,
  mockPriorityFieldKey,
  mockProjectTypeKey,
  mockTaskType,
  mockTaskTypeKey,
  mockUserTypeKey,
} from "./model/config.mock.ts";
import {
  mockChangesetInputCreateTask1,
  mockChangesetInputUpdateTask1,
} from "./model/changeset-input.mock.ts";

describe("changeset processor", () => {
  let db: Database;

  beforeEach(() => {
    db = getTestDatabase();
  });

  describe("processChangesetInput", () => {
    const invalidConfigType = "InvalidConfigType" as ConfigType;
    const testFieldKey = "testField" as ConfigKey;

    const process = async (
      inputs: EntityChangesetInput<NamespaceEditable>[],
      namespace: NamespaceEditable = "record",
    ) => {
      const schema =
        namespace === "config" ? coreConfigSchema : mockRecordSchema;
      return await db.transaction(async (tx) =>
        processChangesetInput(tx, namespace, inputs, schema, GENESIS_ENTITY_ID),
      );
    };

    const expectError = async (
      inputs: EntityChangesetInput<NamespaceEditable>[],
      expectedError: ErrorObject,
      namespace?: NamespaceEditable,
    ) => {
      const result = await process(inputs, namespace);
      const error = throwIfValue(result);
      expect(error).toEqual(expectedError);
    };

    const checkErrors = async (
      inputs: EntityChangesetInput<NamespaceEditable>[],
      expectedErrors: object[],
      namespace?: NamespaceEditable,
    ) => {
      const result = await process(inputs, namespace);
      expect(result).toBeErrWithKey("changeset-input-process-failed");
      const error = throwIfValue(result);
      expect((error.data as { errors: object[] }).errors).toEqual(
        expectedErrors,
      );
    };

    const checkSuccess = async (
      inputs: EntityChangesetInput<NamespaceEditable>[],
      namespace?: NamespaceEditable,
    ) => {
      const result = await process(inputs, namespace);
      expect(result).toBeOk();
    };

    const insertTask1 = async () => {
      await insertRecord(db, mockTask1Record);
    };

    describe("input value types", () => {
      const check = async (
        input: EntityChangesetInput<"record">,
        expected: Record<string, unknown>,
      ) => {
        const result = throwIfError(await process([input]));
        expect(Object.values(result)[0]).toMatchObject(expected);
      };

      it("reads a number as the text of a text field", () =>
        check(
          { type: mockTaskTypeKey, title: 2026 as unknown as string },
          {
            title: "2026",
          },
        ));

      it("reads a number as the text of an allowMultiple field", () =>
        check(
          {
            type: mockTaskTypeKey,
            title: "Task",
            notes: 2026 as unknown as string,
          },
          { notes: ["2026"] },
        ));

      it("reads the numbers of a list as text", () =>
        check(
          {
            type: mockTaskTypeKey,
            title: "Task",
            notes: [2026, "a"] as unknown as string[],
          },
          { notes: ["2026", "a"] },
        ));

      it("reads the default of a type field as the type of the field", async () => {
        const schema = structuredClone(mockRecordSchema);
        schema.types[mockTaskTypeKey].fields.push([
          mockPriceFieldKey,
          { default: "1.10" as unknown as number },
        ]);
        const result = throwIfError(
          await db.transaction(async (tx) =>
            processChangesetInput(
              tx,
              "record",
              [{ type: mockTaskTypeKey, title: "Task" }],
              schema,
              GENESIS_ENTITY_ID,
            ),
          ),
        );
        expect(Object.values(result)[0]).toMatchObject({ price: 1.1 });
      });

      it("reads the value of a list mutation as text", async () => {
        await insertTask1();
        await check(
          {
            uid: mockTask1Uid,
            notes: [["insert", 2026]] as unknown as string[],
          },
          { notes: ["seq", [["insert", "2026", 0]]] },
        );
      });
    });

    describe("changeset creation", () => {
      const checkChangeset = async (
        input: EntityChangesetInput<NamespaceEditable>,
        expected: FieldChangeset,
        namespace?: NamespaceEditable,
      ) => {
        const result = throwIfError(await process([input], namespace));
        expect(Object.values(result)[0]).toEqual(expected);
      };

      it("creates changeset for updated entity", async () => {
        await insertTask1();
        await checkChangeset(
          mockChangesetInputUpdateTask1,
          mockChangesetUpdateTask1,
        );
      });

      it("auto-converts raw string input to diff on diff-encoded text field", async () => {
        await insertTask1();
        const newDescription =
          "Add login and signup functionality with JWT tokens";
        await checkChangeset(
          { uid: mockTask1Uid, description: newDescription },
          {
            description: [
              "diff",
              computeTextDiff(mockTask1Record.description, newDescription),
            ],
          },
        );
      });

      it("passes diff-encoded input through verbatim on diff-encoded field", async () => {
        await insertTask1();
        const ops = computeTextDiff(
          mockTask1Record.description,
          "Add login and signup functionality with JWT tokens",
        );
        await checkChangeset(
          { uid: mockTask1Uid, description: ["diff", ops] },
          { description: ["diff", ops] },
        );
      });

      it("drops no-op diff changes from the changeset", async () => {
        await insertTask1();
        await checkChangeset(
          {
            uid: mockTask1Uid,
            description: mockTask1Record.description,
            title: "Updated title",
          },
          { title: ["set", "Updated title", mockTask1Record.title] },
        );
      });

      it("drops no-op set changes from the changeset", async () => {
        await insertTask1();
        await checkChangeset(
          {
            uid: mockTask1Uid,
            status: mockTask1Record.status, // restated unchanged
            title: "Updated title",
          },
          { title: ["set", "Updated title", mockTask1Record.title] },
        );
      });

      it("drops no-op explicit diff input (only retain ops)", async () => {
        await insertTask1();
        const noopOps = [
          ["retain", mockTask1Record.description.length],
        ] as const;
        await checkChangeset(
          {
            uid: mockTask1Uid,
            description: ["diff", noopOps] as unknown as string,
            title: "Another title",
          },
          { title: ["set", "Another title", mockTask1Record.title] },
        );
      });

      it("rejects diff-encoded input on a field that does not support diff changes", async () => {
        await insertTask1();

        await checkErrors(
          [
            {
              uid: mockTask1Uid,
              title: ["diff", [["retain", 5]]] as unknown as string,
            },
          ],
          [
            {
              index: 0,
              namespace: "record",
              field: "title",
              message: "field does not support diff-encoded changes",
            },
          ],
        );
      });

      it("creates changeset for new config entity with uid field", async () => {
        const result = throwIfError(
          await process(
            [
              {
                type: fieldSystemType,
                key: testFieldKey,
                dataType: "plaintext",
              },
            ],
            "config",
          ),
        );
        expect(result[testFieldKey]).toMatchObject({
          uid: expect.any(String),
          key: testFieldKey,
          type: fieldSystemType,
          dataType: "plaintext",
        });
      });
    });

    describe("upsert", () => {
      it("creates a new entity when the key does not exist", async () => {
        const result = throwIfError(
          await process([
            {
              type: mockTaskTypeKey,
              key: "brand-new-task" as RecordKey,
              title: "New",
            },
          ]),
        );
        const [ref, changeset] = Object.entries(result)[0]!;
        expect(changeset).toMatchObject({
          key: "brand-new-task",
          type: mockTaskTypeKey,
          title: "New",
        });
        expect(ref).not.toBe(mockTask1Uid);
      });

      it("updates the existing entity when the key already exists", async () => {
        await insertTask1();
        const result = throwIfError(
          await process([
            { type: mockTaskTypeKey, key: mockTask1Key, title: "Renamed" },
          ]),
        );
        // update changeset keyed by the existing uid, carries the prior value,
        // and no `type` (updates never restate type)
        expect(result[mockTask1Uid]).toEqual({
          title: ["set", "Renamed", mockTask1Record.title],
        });
      });

      it("routes the same create-shaped input to create when absent, update when present", async () => {
        // The create mock carries `type` + `key` + `uid`: on an empty store it
        // creates, and re-running it once the record exists updates in place.
        const created = throwIfError(
          await process([mockChangesetInputCreateTask1]),
        );
        expect(created[mockTask1Uid]).toMatchObject({
          key: mockTask1Record.key,
          type: mockTask1Record.type,
          title: mockTask1Record.title,
        });

        await insertTask1();
        const updated = throwIfError(
          await process([
            { ...mockChangesetInputCreateTask1, title: "Renamed" },
          ]),
        );
        // resolves to an update keyed by the existing uid (no new uid, no
        // duplicate-key error); restated unchanged fields are dropped, leaving
        // only the title change
        expect(updated[mockTask1Uid]).toEqual({
          title: ["set", "Renamed", mockTask1Record.title],
        });
      });

      it("applies update semantics on the existing path (skips mandatory check)", async () => {
        await insertTask1();
        // `title` is mandatory for create; an upsert resolving to an existing
        // record must not require it.
        await checkSuccess([
          { type: mockTaskTypeKey, key: mockTask1Key, status: "active" },
        ]);
      });

      it("does not raise a uniqueness error when upserting in place", async () => {
        await insertRecord(db, mockUserRecord);
        // A pure create with this email would collide; the upsert resolves to
        // an update of the same record, changing only the name.
        await checkSuccess([
          {
            type: mockUserTypeKey,
            uid: mockUserUid,
            name: "Rick Sanchez",
            [mockFieldKeyEmail]: "rick@example.com",
          } as EntityChangesetInput<"record">,
        ]);
      });

      it("errors when the upsert type mismatches the existing entity", async () => {
        await insertTask1();
        await checkErrors(
          [{ type: mockProjectTypeKey, key: mockTask1Key, title: "x" }],
          [
            {
              index: 0,
              namespace: "record",
              field: "type",
              message: `type "${mockProjectTypeKey}" does not match existing record entity ${mockTask1Key} of type "${mockTaskTypeKey}"`,
            },
          ],
        );
      });

      it("resolves a relation ref to an existing upserted entity, not a new uid", async () => {
        await insertRecord(db, mockProjectRecord);
        const result = throwIfError(
          await process([
            // upsert the project (exists → update)
            {
              type: mockProjectTypeKey,
              key: mockProjectKey,
              title: "Renamed project",
            },
            // create a task that references the project by key
            {
              type: mockTaskTypeKey,
              key: "task-with-project" as RecordKey,
              title: "Task",
              project: mockProjectKey,
            },
          ]),
        );
        const taskChangeset = Object.values(result).find(
          (changeset) => (changeset as FieldChangeset).project !== undefined,
        ) as FieldChangeset;
        expect(taskChangeset.project).toBe(mockProjectUid);
      });

      it("resolves a batch mixing create and update", async () => {
        await insertTask1();
        const result = throwIfError(
          await process([
            { type: mockTaskTypeKey, key: mockTask1Key, title: "Updated 1" },
            {
              type: mockTaskTypeKey,
              key: "fresh-task" as RecordKey,
              title: "Created",
            },
          ]),
        );
        // existing → update keyed by its uid
        expect(result[mockTask1Uid]).toEqual({
          title: ["set", "Updated 1", mockTask1Record.title],
        });
        // new → create keyed by a freshly minted uid
        const createRef = Object.keys(result).find(
          (ref) => ref !== mockTask1Uid,
        )!;
        expect(
          result[createRef as keyof typeof result] as FieldChangeset,
        ).toMatchObject({
          key: "fresh-task",
          type: mockTaskTypeKey,
          title: "Created",
        });
      });
    });

    describe("default values", () => {
      const check = async (
        input: EntityChangesetInput<"record">,
        expected: Record<string, unknown>,
      ) => {
        const result = throwIfError(await process([input]));
        expect(Object.values(result)[0]).toMatchObject(expected);
      };

      it("includes field default values in changeset for new entity", () =>
        check(
          { type: mockTaskTypeKey, title: "Task without priority" },
          { priority: "medium", status: "pending" },
        ));

      it("includes type-level default over field-level default", () =>
        check(
          { type: mockProjectTypeKey, title: "Project" },
          { status: "active" },
        ));

      it("does not override user-provided value with default", () =>
        check(
          { type: mockTaskTypeKey, title: "Task", priority: "high" },
          { priority: "high" },
        ));

      it("skips default when 'when' condition is not met", async () => {
        const result = throwIfError(
          await process([
            {
              type: mockTaskTypeKey,
              title: "Pending Task",
              status: "pending",
            },
          ]),
        );
        expect(Object.values(result)[0]).not.toHaveProperty("completedAt");
      });

      it("applies default when 'when' condition is met", () =>
        check(
          {
            type: mockTaskTypeKey,
            title: "Complete Task",
            status: "complete",
          },
          { completedAt: "2024-01-01T00:00:00.000Z" },
        ));

      it("accepts Field with valid default matching dataType", () =>
        checkSuccess(
          [
            {
              type: fieldSystemType,
              key: "testDefaultField" as ConfigKey,
              dataType: "plaintext",
              default: "hello",
            },
          ],
          "config",
        ));

      it("accepts Field with integer default", () =>
        checkSuccess(
          [
            {
              type: fieldSystemType,
              key: "testIntField" as ConfigKey,
              dataType: "integer",
              default: 42,
            },
          ],
          "config",
        ));

      it("accepts Field with boolean default", () =>
        checkSuccess(
          [
            {
              type: fieldSystemType,
              key: "testBoolField" as ConfigKey,
              dataType: "boolean",
              default: true,
            },
          ],
          "config",
        ));

      it("rejects Field with default not matching dataType", () =>
        checkErrors(
          [
            {
              type: fieldSystemType,
              key: "testBadDefault" as ConfigKey,
              dataType: "integer",
              default: "not a number",
            },
          ],
          [
            {
              index: 0,
              namespace: "config",
              field: "default",
              message: expect.stringContaining(
                "default value does not match dataType 'integer'",
              ),
            },
          ],
          "config",
        ));

      it("rejects Type with field attr default not matching field dataType", () =>
        checkErrors(
          [
            {
              type: typeSystemType,
              key: "TestTypeBadDefault" as ConfigKey,
              name: "Test Type",
              fields: [["name", { default: 123 }]],
            },
          ],
          [
            {
              index: 0,
              namespace: "config",
              field: "fields.name.default",
              message: expect.stringContaining(
                "default value does not match dataType 'plaintext'",
              ),
            },
          ],
          "config",
        ));

      it("accepts Field with option default matching valid option", () =>
        checkSuccess(
          [
            {
              type: fieldSystemType,
              key: "testOptionField" as ConfigKey,
              dataType: "option",
              options: [{ key: "a" }, { key: "b" }],
              default: "a",
            },
          ],
          "config",
        ));

      it("rejects Field with option default not in options list", () =>
        checkErrors(
          [
            {
              type: fieldSystemType,
              key: "testBadOptionField" as ConfigKey,
              dataType: "option",
              options: [{ key: "a" }, { key: "b" }],
              default: "invalid",
            },
          ],
          [
            {
              index: 0,
              namespace: "config",
              field: "default",
              message: expect.stringContaining(
                "Invalid option value: invalid. Expected one of: a, b",
              ),
            },
          ],
          "config",
        ));
    });

    describe("validation", () => {
      it("rejects create with invalid record type", () =>
        expectError(
          [{ type: mockNotExistingRecordTypeKey, name: "Test Item" }],
          {
            key: "changeset-input-process-failed",
            message: "failed creating changeset",
            data: {
              errors: [
                {
                  index: 0,
                  namespace: "record",
                  field: "type",
                  message: "invalid type: NotExistingRecordType",
                },
              ],
            },
          },
        ));

      it("rejects create with invalid config type", () =>
        expectError(
          [{ type: invalidConfigType, key: testFieldKey }],
          {
            key: "changeset-input-process-failed",
            message: "failed creating changeset",
            data: {
              errors: [
                {
                  index: 0,
                  namespace: "config",
                  field: "type",
                  message: "invalid type: InvalidConfigType",
                },
              ],
            },
          },
          "config",
        ));

      it("rejects create missing mandatory property", () =>
        checkErrors(
          [{ type: mockTaskTypeKey }],
          [
            {
              index: 0,
              namespace: "record",
              field: "title",
              message: "mandatory property is missing or null",
            },
          ],
        ));

      it("accepts create without conditional required field when condition not met", () =>
        checkSuccess([
          { type: mockTaskTypeKey, title: "Task", status: "pending" },
        ]));

      it("rejects create missing conditional required field when condition is met", () =>
        checkErrors(
          [
            {
              type: mockTaskTypeKey,
              title: "Cancelled Task",
              status: "cancelled",
            },
          ],
          [
            {
              index: 0,
              namespace: "record",
              field: "cancelReason",
              message: "mandatory property is missing or null",
            },
          ],
        ));

      it("reads the value of a when filter as the type of the field it names", async () => {
        const schema = structuredClone(mockRecordSchema);
        schema.fields.cancelReason!.when = { price: "1.10" };
        const result = await db.transaction(async (tx) =>
          processChangesetInput(
            tx,
            "record",
            [{ type: mockTaskTypeKey, title: "Task", price: 1.1 }],
            schema,
            GENESIS_ENTITY_ID,
          ),
        );
        expect(result).toBeErrWithKey("changeset-input-process-failed");
      });

      it("accepts create with conditional required field when condition is met", () =>
        checkSuccess([
          {
            type: mockTaskTypeKey,
            title: "Cancelled Task",
            status: "cancelled",
            cancelReason: "No longer needed",
          },
        ]));

      it("rejects update to status triggering conditional required field", async () => {
        await insertTask1();
        await checkErrors(
          [{ uid: mockTask1Record.uid, status: "cancelled" }],
          [
            {
              index: 0,
              namespace: "record",
              field: "cancelReason",
              message: "mandatory property is missing or null",
            },
          ],
        );
      });

      it("accepts update to status with conditional required field provided", async () => {
        await insertTask1();
        await checkSuccess([
          {
            uid: mockTask1Record.uid,
            status: "cancelled",
            cancelReason: "Project cancelled",
          },
        ]);
      });

      it("rejects create missing multiple mandatory properties", () =>
        checkErrors(
          [{ type: fieldSystemType }],
          [
            {
              index: 0,
              namespace: "config",
              field: "key",
              message: "mandatory property is missing or null",
            },
            {
              index: 0,
              namespace: "config",
              field: "dataType",
              message: "mandatory property is missing or null",
            },
          ],
          "config",
        ));

      it("validates multiple changesets and reports all errors", () =>
        checkErrors(
          [
            { type: mockTaskTypeKey },
            {
              title: "Updated Task",
            } as unknown as EntityChangesetInput<"record">,
          ],
          [
            {
              index: 0,
              namespace: "record",
              field: "title",
              message: "mandatory property is missing or null",
            },
            {
              index: 1,
              namespace: "record",
              field: "type",
              message: "type is required for create entity changeset",
            },
          ],
        ));

      it("rejects undefined fields in schema for create and update", async () => {
        await insertTask1();
        await checkErrors(
          [
            {
              type: mockTaskTypeKey,
              title: "Test Task",
              invalidField: "test value",
            } as EntityChangesetInput<"record">,
            { uid: mockTask1Uid, anotherInvalidField: "test" },
          ],
          [
            {
              index: 0,
              namespace: "record",
              field: "invalidField",
              message: 'field "invalidField" is not defined in schema',
            },
            {
              index: 1,
              namespace: "record",
              field: "anotherInvalidField",
              message: 'field "anotherInvalidField" is not defined in schema',
            },
          ],
        );
      });

      it("rejects reserved keys on create and update", async () => {
        await insertConfig(db, mockPriorityField);
        await checkErrors(
          [
            {
              type: fieldSystemType,
              key: "first" as ConfigKey,
              dataType: "plaintext",
            },
            { uid: mockPriorityField.uid, key: "last" as ConfigKey },
          ],
          [
            {
              index: 0,
              namespace: "config",
              field: "key",
              message: 'key "first" is reserved and cannot be used',
            },
            {
              index: 1,
              namespace: "config",
              field: "key",
              message: 'key "last" is reserved and cannot be used',
            },
          ],
          "config",
        );
      });

      it("rejects keys that match the UID format", async () => {
        await insertConfig(db, mockPriorityField);
        await checkErrors(
          [
            {
              type: fieldSystemType,
              key: "_0a1b2c3d4e" as ConfigKey,
              dataType: "plaintext",
            },
            { uid: mockPriorityField.uid, key: "0a1b2c3d4e5" as ConfigKey },
          ],
          [
            {
              index: 0,
              namespace: "config",
              field: "key",
              message:
                'key "_0a1b2c3d4e" is ambiguous because it matches the UID format',
            },
            {
              index: 1,
              namespace: "config",
              field: "key",
              message:
                'key "0a1b2c3d4e5" is ambiguous because it matches the UID format',
            },
          ],
          "config",
        );
      });

      it("validates field data types", () =>
        checkErrors(
          [
            {
              type: fieldSystemType,
              key: testFieldKey,
              dataType: { nested: 1 } as unknown as string,
            },
          ],
          [
            {
              index: 0,
              namespace: "config",
              field: "dataType",
              message: "Expected non-empty string for option",
            },
          ],
          "config",
        ));

      it("validates option values against allowed options", () =>
        checkErrors(
          [
            {
              type: fieldSystemType,
              key: testFieldKey,
              dataType: "invalidDataType",
            },
          ],
          [
            {
              index: 0,
              namespace: "config",
              field: "dataType",
              message: expect.stringContaining(
                "Invalid option value: invalidDataType",
              ),
            },
          ],
          "config",
        ));

      const createStatusOnlySchema = () => {
        const schema = structuredClone(mockRecordSchema);
        schema.types[mockTaskTypeKey].fields = schema.types[
          mockTaskTypeKey
        ].fields.map((ref) =>
          (Array.isArray(ref) ? ref[0] : ref) === "status"
            ? ["status", { only: ["pending", "active"] }]
            : ref,
        );
        return schema;
      };

      const checkStatusOnlyConstraintError = async (
        input: EntityChangesetInput<"record">,
      ) => {
        const result = await db.transaction(async (tx) =>
          processChangesetInput(
            tx,
            "record",
            [input],
            createStatusOnlySchema(),
            GENESIS_ENTITY_ID,
          ),
        );

        expect(result).toBeErrWithKey("changeset-input-process-failed");
        const error = throwIfValue(result);
        expect((error.data as { errors: object[] }).errors).toEqual([
          {
            index: 0,
            namespace: "record",
            field: "status",
            message: expect.stringContaining("Invalid option value: complete"),
          },
        ]);
      };

      it("enforces type-level only constraints for option fields on create", () =>
        checkStatusOnlyConstraintError({
          type: mockTaskTypeKey,
          title: "Task with invalid status",
          status: "complete",
        }));

      it("enforces type-level only constraints for option fields on update", async () => {
        await insertTask1();
        await checkStatusOnlyConstraintError({
          uid: mockTask1Uid,
          status: "complete",
        });
      });

      it("validates values in list mutations", async () => {
        await insertTask1();
        await checkErrors(
          [
            {
              uid: mockTask1Record.uid,
              tags: [
                ["insert", 123 as unknown as string, 0],
                ["remove", 456 as unknown as string, 1],
              ],
            },
          ],
          [
            {
              index: 0,
              namespace: "record",
              field: "tags",
              message: expect.stringContaining("Invalid insert value"),
            },
            {
              index: 0,
              namespace: "record",
              field: "tags",
              message: expect.stringContaining("Invalid remove value"),
            },
          ],
        );
      });

      it("rejects list edits on a single properties object", async () => {
        await insertTask1();
        await checkErrors(
          [{ uid: mockTask1Record.uid, properties: ["insert", { rating: 5 }] }],
          [
            {
              index: 0,
              namespace: "record",
              field: "properties",
              message: "Expected object, got: array",
            },
          ],
        );
      });

      it("accepts valid list mutations", async () => {
        await insertTask1();
        await checkSuccess([
          {
            uid: mockTask1Record.uid,
            tags: [
              ["insert", "urgent", 0],
              ["remove", "important", 2],
            ],
          },
        ]);
      });

      it("rejects duplicate unique field value", async () => {
        await insertRecord(db, mockUserRecord);
        await checkErrors(
          [
            {
              type: mockUserTypeKey,
              name: "Richard",
              [mockFieldKeyEmail]: "rick@example.com",
            },
          ],
          [
            {
              index: 0,
              namespace: "record",
              field: mockFieldKeyEmail,
              message: expect.stringContaining(
                "value must be unique, already exists",
              ),
            },
          ],
        );
      });

      it("rejects updates to immutable fields", async () => {
        await insertConfig(db, mockPriorityField);
        await checkErrors(
          [
            { key: mockPriorityFieldKey, dataType: "integer" },
            { key: mockPriorityFieldKey, allowMultiple: true },
            { key: mockPriorityFieldKey, unique: true },
          ],
          [
            {
              index: 0,
              namespace: "config",
              field: "dataType",
              message: "field is immutable and cannot be updated",
            },
            {
              index: 1,
              namespace: "config",
              field: "allowMultiple",
              message: "field is immutable and cannot be updated",
            },
            {
              index: 2,
              namespace: "config",
              field: "unique",
              message: "field is immutable and cannot be updated",
            },
          ],
          "config",
        );
      });

      it("creates Field with dataType='plaintext'", () =>
        checkSuccess(
          [
            {
              type: fieldSystemType,
              key: "testStringField" as ConfigKey,
              dataType: "plaintext",
            },
          ],
          "config",
        ));

      it("creates Field with dataType='plaintext' and unique constraint", () =>
        checkSuccess(
          [
            {
              type: fieldSystemType,
              key: "testStringField2" as ConfigKey,
              dataType: "plaintext",
              unique: true,
            },
          ],
          "config",
        ));

      it("creates Type with fields using ObjTuple format", () =>
        checkSuccess(
          [
            {
              type: typeSystemType,
              key: "TestType" as ConfigKey,
              name: "Test Type",
              fields: [{ title: { required: true } }, "description"],
            },
          ],
          "config",
        ));

      it("creates Type with rules that name options like 1h and in progress", () =>
        checkSuccess(
          [
            {
              type: fieldSystemType,
              key: "effort" as ConfigKey,
              dataType: "option",
              options: ["1h", "in progress"],
            },
            {
              type: typeSystemType,
              key: "Job" as ConfigKey,
              fields: [["effort", { only: ["1h"], exclude: ["in progress"] }]],
            },
          ],
          "config",
        ));

      it("type that requires at least one alias is accepted", () =>
        checkSuccess(
          [
            {
              type: typeSystemType,
              key: "Job" as ConfigKey,
              fields: [["aliases", { min: 1 }]],
            },
          ],
          "config",
        ));

      it("field whose attribute has its own description is accepted", () =>
        checkSuccess(
          [
            {
              type: fieldSystemType,
              key: "rated" as ConfigKey,
              dataType: "plaintext",
              attributes: [["role", { description: "Why" }]],
            },
          ],
          "config",
        ));
    });

    describe("field attributes", () => {
      const role = { role: "lead" };

      const processTask = async (
        before: Fieldset,
        input: Fieldset,
        schema = mockAttributedRecordSchema,
      ) => {
        await insertRecord(db, { ...mockTask1Record, ...before });
        return db.transaction((tx) =>
          processChangesetInput(
            tx,
            "record",
            [{ uid: mockTask1Uid, ...input }],
            schema,
            GENESIS_ENTITY_ID,
          ),
        );
      };

      const processNew = (
        input: Fieldset,
        schema = mockAttributedRecordSchema,
      ) =>
        db.transaction((tx) =>
          processChangesetInput(
            tx,
            "record",
            [{ type: mockTaskTypeKey, title: "New", ...input }],
            schema,
            GENESIS_ENTITY_ID,
          ),
        );

      const checkEdit = async (
        before: Fieldset,
        input: Fieldset,
        expected: Fieldset,
      ) => {
        const task: Fieldset = { ...mockTask1Record, ...before };
        const result = throwIfError(await processTask(before, input));
        const changeset = result[mockTask1Uid]!;
        const changed = applyChangeset(task, changeset);
        expect(changed).toEqual({ ...task, ...expected });
        expect(applyChangeset(changed, inverseChangeset(changeset))).toEqual(
          task,
        );
      };

      const checkResultError = (
        result: Awaited<ReturnType<typeof processTask>>,
        field: string,
        message: string,
      ) => {
        expect(result).toBeErrWithKey("changeset-input-process-failed");
        expect(throwIfValue(result).data).toEqual({
          errors: [
            {
              index: 0,
              namespace: "record",
              field,
              message: expect.stringContaining(message),
            },
          ],
        });
      };

      const checkError = async (
        before: Fieldset,
        input: Fieldset,
        field: string,
        message: string,
      ) => checkResultError(await processTask(before, input), field, message);

      describe("stored values", () => {
        const check = async (
          field: string,
          input: FieldValue,
          expected = input,
        ) => {
          const result = throwIfError(await processNew({ [field]: input }));
          const [changeset] = Object.values(result);
          expect(applyChangeset({}, changeset!)[field]).toEqual(expected);
        };

        it.each([
          ["text is stored with its role", "email", ["rating", role]],
          [
            "text named like a list insert is stored with its role",
            "email",
            ["insert", role],
          ],
          [
            "text named like a replacement is stored with its role",
            "email",
            ["set", role],
          ],
          [
            "text named like an attribute patch is stored with its role",
            "email",
            ["patch", role],
          ],
          [
            "formatted text is stored with its role",
            "summary",
            ["Some *text*", role],
          ],
          ["number is stored with its rank", "price", [0.5, { rank: 2 }]],
          [
            "negative answer is stored with its role",
            "favorite",
            [false, role],
          ],
          ["date is stored with its role", "dueDate", ["2026-01-02", role]],
          ["option is stored with its role", "status", ["active", role]],
          ["object is stored with its rank", "origin", [{ a: 1 }, { rank: 2 }]],
          [
            "text in a list is stored with its role",
            "aliases",
            ["title", ["rating", role]],
          ],
          [
            "number between equal ones in a list is stored with its role",
            "scores",
            [1, [2, role], 1],
          ],
          [
            "object in a list is stored with its role",
            "stops",
            [{ a: 1 }, [{ b: 2 }, role]],
          ],
          [
            "list that starts like a series of list edits is stored as a list",
            "aliases",
            ["seq", ["rating", role]],
          ],
          [
            "list that starts like a text edit is stored as a list",
            "aliases",
            ["diff", ["rating", role]],
          ],
          [
            "list that starts like a removal is stored as a list",
            "aliases",
            ["clear", ["rating", role]],
          ],
        ] as [string, string, FieldValue][])("%s", (_, field, input) =>
          check(field, input),
        );

        it("plain value written over an attributed one has no attributes", () =>
          checkEdit(
            { aliases: [["rating", role]] },
            { aliases: ["rating"] },
            { aliases: ["rating"] },
          ));
      });

      describe("list edits", () => {
        const title: FieldValue = ["title", { role: "a", rank: 1 }];
        const check = (aliases: FieldValue, expected: FieldValue) =>
          checkEdit(
            { aliases: [title, "rating"] },
            { aliases },
            { aliases: expected },
          );

        it("adds a value between two values", () =>
          check(
            ["insert", ["new", role], 1],
            [title, ["new", role], "rating"],
          ));

        it("new value with a role, written as a map, is added at the end", () =>
          check(["insert", { new: role }], [title, "rating", ["new", role]]));

        it("patches a value without attributes", () =>
          check(["patch", "rating", role], [title, ["rating", role]]));

        it("changed attribute leaves the other one", () =>
          check(
            ["patch", "title", role],
            [["title", { ...role, rank: 1 }], "rating"],
          ));

        it("cleared attribute leaves the other one", () =>
          check(
            ["patch", "title", { role: null }],
            [["title", { rank: 1 }], "rating"],
          ));

        it("value whose attributes are all cleared becomes a plain value", () =>
          check(
            ["patch", "title", { role: null, rank: null }],
            ["title", "rating"],
          ));

        it("removes a value named without its attributes", () =>
          check(["remove", "title"], ["rating"]));

        it("removes a value by its position alone", () =>
          check(["remove", null, 0], ["rating"]));

        it("patches a value by its position alone", () =>
          check(["patch", null, role, 1], [title, ["rating", role]]));

        it("value added and patched in the same update as two other edits", () =>
          check(
            [
              ["insert", "new", 0],
              ["patch", "new", role],
              ["remove", "title"],
              ["patch", "rating", { rank: 2 }],
            ],
            [
              ["new", role],
              ["rating", { rank: 2 }],
            ],
          ));

        it("number in a list gets a role", () =>
          checkEdit(
            { scores: [1, 2] },
            { scores: ["patch", 2, role] },
            { scores: [1, [2, role]] },
          ));

        it("object in a list gets a role", () =>
          checkEdit(
            { stops: [{ a: 1 }] },
            { stops: ["patch", { a: 1 }, role] },
            { stops: [[{ a: 1 }, role]] },
          ));

        it("patch to the same attribute changes nothing", async () =>
          expect(
            await processTask(
              { aliases: [title] },
              { aliases: ["patch", "title", { role: "a" }] },
            ),
          ).toBeOkWith({}));

        const checkMissing = (aliases: FieldValue) =>
          checkError(
            { aliases: ["title"] },
            { aliases },
            "aliases",
            '"missing" is not in the list',
          );

        it("role for a value that is not in the list is refused", () =>
          checkMissing(["patch", "missing", role]));

        it("removal of a value that is not in the list is refused", () =>
          checkMissing(["remove", "missing"]));
      });

      describe("equal values", () => {
        const plain = ["a", "b", "a"];
        const attributed: FieldValue = [["a", role], "b", "a"];
        const check = (
          before: FieldValue,
          aliases: FieldValue,
          expected: FieldValue,
        ) => checkEdit({ aliases: before }, { aliases }, { aliases: expected });
        const checkRejected = (
          before: FieldValue,
          aliases: FieldValue,
          message: string,
        ) => checkError({ aliases: before }, { aliases }, "aliases", message);

        it("second of two equal values gets a role by its position", () =>
          check(plain, ["patch", "a", role, 2], ["a", "b", ["a", role]]));

        it("removal of a value that occurs twice removes its last occurrence", () =>
          check(plain, ["remove", "a"], ["a", "b"]));

        it("removes the value that has the given attributes", () =>
          check(attributed, ["remove", ["a", role]], ["b", "a"]));

        it("rejects a patch without a position", () =>
          checkRejected(plain, ["patch", "a", role], "positions 0, 2"));

        it("rejects a removal when only one of them has attributes", () =>
          checkRejected(attributed, ["remove", "a"], "positions 0, 2"));

        it("rejects a position that holds another value", () =>
          checkRejected(
            plain,
            ["patch", "a", role, 1],
            'position 1 holds "b"',
          ));

        it("rejects a position outside the list", () =>
          checkRejected(plain, ["patch", "a", role, 3], "position 3"));
      });

      describe("edits of a single value", () => {
        it("text without attributes gets a role", () =>
          checkEdit(
            { email: "x" },
            { email: ["patch", "x", role] },
            { email: ["x", role] },
          ));

        it("number without attributes gets a role", () =>
          checkEdit(
            { price: 5 },
            { price: ["patch", 5, role] },
            { price: [5, role] },
          ));

        it("patches the value without a selector", () =>
          checkEdit(
            { favorite: true },
            { favorite: ["patch", null, role] },
            { favorite: [true, role] },
          ));

        it("role is changed and rank cleared in one patch", () =>
          checkEdit(
            { email: ["x", { role: "a", rank: 1 }] },
            { email: ["patch", "x", { ...role, rank: null }] },
            { email: ["x", role] },
          ));

        it("text with one changed word keeps its role", () =>
          checkEdit(
            { summary: ["Old text", role] },
            {
              summary: [
                "diff",
                computeTextDiff("Old text", "New text"),
              ] as FieldValue,
            },
            { summary: ["New text", role] },
          ));

        it("rejects a patch of an empty field", () =>
          checkError(
            {},
            { email: ["patch", "x", role] },
            "email",
            "has no value",
          ));

        it("rejects a patch of another value", () =>
          checkError(
            { email: "y" },
            { email: ["patch", "x", role] },
            "email",
            'holds "y"',
          ));
      });

      describe("invalid attributes", () => {
        const before = { aliases: ["rating"], email: "x" };
        const objectRole = { role: { nested: 1 } };
        const unknown = { unknown: 1 };

        it.each([
          [
            "list value with an object as its role is refused",
            "aliases",
            [["rating", objectRole]],
          ],
          [
            "inserted value with an object as its role is refused",
            "aliases",
            ["insert", ["new", objectRole]],
          ],
          [
            "patch that sets an object as the role is refused",
            "aliases",
            ["patch", "rating", objectRole],
          ],
          [
            "linked record with an object as its role is refused",
            "owners",
            [[mockUserUid, objectRole]],
          ],
          [
            "single value with an object as its role is refused",
            "email",
            ["x", objectRole],
          ],
        ] as [string, string, FieldValue][])("%s", (_, field, input) =>
          checkError(
            before,
            { [field]: input },
            `${field}.role`,
            "Expected string",
          ),
        );

        it.each([
          [
            "list value with an undeclared attribute is refused",
            "aliases",
            [["rating", unknown]],
          ],
          [
            "inserted value with an undeclared attribute is refused",
            "aliases",
            ["insert", ["new", unknown]],
          ],
          [
            "patch that sets an undeclared attribute is refused",
            "aliases",
            ["patch", "rating", unknown],
          ],
          [
            "linked record with an undeclared attribute is refused",
            "owners",
            [[mockUserUid, unknown]],
          ],
          [
            "single value with an undeclared attribute is refused",
            "email",
            ["x", unknown],
          ],
        ] as [string, string, FieldValue][])("%s", (_, field, input) =>
          checkError(
            before,
            { [field]: input },
            `${field}.unknown`,
            'does not accept the attribute "unknown"',
          ),
        );

        it("rejects a wrong underlying number", () =>
          checkError({}, { price: ["five", role] }, "price", "Expected"));

        it("rejects a wrong underlying option", () =>
          checkError({}, { status: ["other", role] }, "status", "option"));

        describe.each([
          ["notes", "a"],
          ["tags", "a"],
          [mockScoresFieldKey, 1],
        ] as [string, FieldValue][])(
          "in %s, which declares none",
          (field, value) => {
            const { fields } = mockAttributedRecordSchema;
            const schema: RecordSchema = {
              ...mockAttributedRecordSchema,
              fields: {
                ...fields,
                [field]: omit(fields[field]!, ["attributes"]),
              },
            };

            const checkRefused = async (input: FieldValue) =>
              expect(
                await processTask(
                  { [field]: [value] },
                  { [field]: input },
                  schema,
                ),
              ).toBeErrWithKey("changeset-input-process-failed");

            it("new list with a role on its value is refused", () =>
              checkRefused([[value, role]]));

            it("inserted value with a role is refused", () =>
              checkRefused(["insert", [value, role]]));

            it("role for a stored value is refused", () =>
              checkRefused(["patch", value, role]));
          },
        );

        it("rejects a patch in a new record of a field that declares none", async () =>
          expect(
            await processNew({
              notes: [
                ["insert", "a"],
                ["patch", "a", role],
              ],
            }),
          ).toBeErrWithKey("changeset-input-process-failed"));
      });

      describe("uniqueness", () => {
        it.each([
          ["plain value that another record has is refused", "a", "a"],
          [
            "plain value that another record has with a role is refused",
            ["a", role],
            "a",
          ],
          [
            "value with a role that another record has without one is refused",
            "a",
            ["a", role],
          ],
        ] as [string, FieldValue, FieldValue][])(
          "%s",
          async (_, stored, email) => {
            await insertRecord(db, { ...mockUserRecord, email: stored });
            await checkError({}, { email }, "email", "must be unique");
          },
        );
      });

      describe("type rules", () => {
        const schema: RecordSchema = {
          ...mockAttributedRecordSchema,
          types: {
            ...mockAttributedRecordSchema.types,
            [mockTaskTypeKey]: {
              ...mockTaskType,
              fields: [
                ["email" as ConfigKey, { required: true }],
                ["status" as ConfigKey, { value: "active" }],
              ],
            },
          },
        };

        it("accepts an attributed value in a required and a fixed field", async () =>
          expect(
            await processNew(
              { email: ["x", role], status: ["active", role] },
              schema,
            ),
          ).toBeOk());

        it("rejects a missing required value", async () =>
          checkResultError(
            await processNew({ status: "active" }, schema),
            "email",
            "mandatory",
          ));

        it("rejects an attributed value other than the fixed one", async () =>
          checkResultError(
            await processNew({ email: "x", status: ["pending", role] }, schema),
            "status",
            "active",
          ));
      });
    });
  });
});
