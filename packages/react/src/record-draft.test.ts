import { describe, expect, it } from "bun:test";
import { isErr, throwIfError } from "@binder/utils";
import type {
  FieldChangesetInput,
  Fieldset,
  FieldValue,
} from "@binder/repo/model";
import {
  mockAttributedRecordSchema,
  mockProjectRecord,
  mockProjectUid,
  mockRecordSchema,
  mockTask1Record,
  mockTask1Uid,
  mockTask2Record,
} from "@binder/repo/mocks";
import {
  createRecordDraft,
  draftToInput,
  getDraftFields,
  setDraftValue,
  validateDraft,
} from "./index.ts";
import { getAddableFields, getDraftValues } from "./record-draft.ts";

const createDraft = (
  input: FieldChangesetInput,
  base?: Fieldset,
  schema = mockRecordSchema,
) => throwIfError(createRecordDraft(schema, input, base));

const checkInput = (
  input: FieldChangesetInput,
  base: Fieldset | undefined,
  expected: FieldChangesetInput | null,
  schema = mockRecordSchema,
) =>
  expect(
    draftToInput(schema, createDraft(input, base, schema)) as unknown,
  ).toEqual(expected);

const getFieldKeys = (input: FieldChangesetInput, base?: Fieldset) =>
  getDraftFields(mockRecordSchema, createDraft(input, base)).map(
    ({ field }) => field.key as string,
  );

const checkErrors = (
  input: FieldChangesetInput,
  base: Fieldset | undefined,
  expected: Record<string, string[]>,
  schema = mockRecordSchema,
) =>
  expect(validateDraft(schema, createDraft(input, base, schema))).toEqual(
    expected,
  );

const checkRejected = (
  input: FieldChangesetInput,
  base: Fieldset,
  message: string,
  schema = mockRecordSchema,
) => {
  const draft = createRecordDraft(schema, input, base);
  expect(isErr(draft) && draft.error.message).toBe(message);
};

describe("record draft", () => {
  describe("saved input", () => {
    it("new task without a status and priority is saved with their defaults", () =>
      checkInput({ type: "Task", title: "Launch" }, undefined, {
        type: "Task",
        title: "Launch",
        status: "pending",
        priority: "medium",
      }));

    it("new task whose default priority was cleared is saved without a priority", () =>
      checkInput({ type: "Task", title: "Launch", priority: null }, undefined, {
        type: "Task",
        title: "Launch",
        status: "pending",
        priority: null,
      }));

    it("stored record sends only the changed fields", () =>
      checkInput(
        { key: mockTask1Record.key, title: "Launch", status: "pending" },
        mockTask1Record,
        { $ref: mockTask1Uid, title: "Launch" },
      ));

    it("proposal that restates the stored values changes nothing", () =>
      checkInput(
        { $ref: mockTask1Uid, title: mockTask1Record.title },
        mockTask1Record,
        null,
      ));

    it("input with a type updates a record that already exists", () =>
      checkInput(
        { type: "Task", key: mockTask1Record.key, title: "Launch" },
        mockTask1Record,
        { $ref: mockTask1Uid, title: "Launch" },
      ));

    it("list insertion becomes the full edited list", () =>
      checkInput(
        { $ref: mockTask1Uid, tags: [["insert", "done"]] },
        mockTask1Record,
        { $ref: mockTask1Uid, tags: ["urgent", "important", "done"] },
      ));

    it("deletion proposed by key is saved with the UID of the record", () =>
      checkInput({ key: mockTask1Record.key, $delete: true }, mockTask1Record, {
        $ref: mockTask1Uid,
        $delete: true,
      }));

    it("value left undefined keeps the stored value", () =>
      checkInput(
        { $ref: mockTask1Uid, title: "Launch", description: undefined! },
        mockTask1Record,
        { $ref: mockTask1Uid, title: "Launch" },
      ));

    it("cleared list is sent as an empty list", () =>
      checkInput({ $ref: mockTask1Uid, tags: null }, mockTask1Record, {
        $ref: mockTask1Uid,
        tags: [],
      }));

    it("list that starts with the word set is kept as written", () =>
      checkInput(
        { $ref: mockTask1Uid, tags: ["set", "done"] },
        mockTask1Record,
        { $ref: mockTask1Uid, tags: ["set", "done"] },
      ));

    it("completed task whose default completion time was cleared is saved without one", () =>
      checkInput(
        { type: "Task", title: "A", status: "complete", completedAt: null },
        undefined,
        {
          type: "Task",
          title: "A",
          status: "complete",
          priority: "medium",
          completedAt: null,
        },
      ));

    it("single default of a list field becomes a list", () => {
      const schema = {
        ...mockRecordSchema,
        fields: {
          ...mockRecordSchema.fields,
          tags: { ...mockRecordSchema.fields.tags!, default: "new" },
        },
      };
      const draft = throwIfError(
        createRecordDraft(schema, { type: "Task", title: "A" }),
      );
      expect({
        tags: getDraftValues(draft).tags,
        errors: validateDraft(schema, draft),
      }).toEqual({ tags: ["new"], errors: {} });
    });
  });

  describe("rejected proposals", () => {
    it("removal of a tag that the record does not have is refused", () =>
      checkRejected(
        { $ref: mockTask1Uid, tags: [["remove", "missing"]] },
        mockTask1Record,
        'The proposed change to "tags" does not fit the stored value',
      ));

    it("new project with the key of a stored task is refused", () =>
      checkRejected(
        { type: "Project", key: mockTask1Record.key, title: "New" },
        mockTask1Record,
        'The record "task-implement-user-auth" has the type Task, not Project',
      ));

    it("tasks of a stored project, which are stored on the tasks", () =>
      checkRejected(
        { $ref: mockProjectUid, tasks: [["insert", mockTask1Uid]] },
        mockProjectRecord,
        'Change "project" on the linked records instead of "tasks"',
      ));

    it("field that the schema does not define is refused", () =>
      checkRejected(
        { $ref: mockTask1Uid, unknown: "x" },
        mockTask1Record,
        'The field "unknown" cannot be set',
      ));
  });

  describe("values with attributes", () => {
    const base: Fieldset = {
      ...mockTask1Record,
      price: 5,
      aliases: ["a", ["b", { role: "x" }], "a"],
    };
    const check = (fields: Fieldset, expected: Fieldset) => {
      const input = { $ref: mockTask1Uid, ...fields } as FieldChangesetInput;
      checkErrors(input, base, {}, mockAttributedRecordSchema);
      checkInput(
        input,
        base,
        { $ref: mockTask1Uid, ...expected } as FieldChangesetInput,
        mockAttributedRecordSchema,
      );
    };
    const checkUnfit = (field: string, value: FieldValue) =>
      checkRejected(
        { $ref: mockTask1Uid, [field]: value } as FieldChangesetInput,
        base,
        `The proposed change to "${field}" does not fit the stored value`,
        mockAttributedRecordSchema,
      );

    it("price that gets a role is saved with the role", () =>
      check(
        { price: ["patch", 5, { role: "estimate" }] },
        { price: [5, { role: "estimate" }] },
      ));

    it("alias whose role is cleared is saved as a plain value", () =>
      check(
        { aliases: ["patch", "b", { role: null }] },
        { aliases: ["a", "b", "a"] },
      ));

    it("patch sets the role of the last of two equal aliases", () =>
      check(
        { aliases: ["patch", "a", { role: "last" }, "last"] },
        { aliases: ["a", ["b", { role: "x" }], ["a", { role: "last" }]] },
      ));

    it("patch that does not say which equal alias it means is refused", () =>
      checkUnfit("aliases", ["patch", "a", { role: "x" }]));

    it("patch of a price that the record does not have is refused", () =>
      checkUnfit("price", ["patch", 6, { role: "x" }]));

    it("undeclared attribute is reported", () =>
      checkErrors(
        { $ref: mockTask1Uid, owners: [["user-1", { other: 1 }]] },
        base,
        {
          owners: [expect.stringContaining("does not accept")],
        },
      ));
  });

  describe("fields", () => {
    it("cancel reason is shown for a cancelled task but not for a pending one", () => {
      const isShown = (status: string) =>
        getFieldKeys({ type: "Task", status }).includes("cancelReason");
      expect([isShown("pending"), isShown("cancelled")]).toEqual([false, true]);
    });

    it("completing a new task fills in its default completion time", () => {
      const draft = setDraftValue(
        mockRecordSchema,
        createDraft({ type: "Task" }),
        "status",
        "complete",
      );
      expect(getDraftValues(draft).completedAt).toBe(
        "2024-01-01T00:00:00.000Z",
      );
    });

    it("tasks of a stored project are read-only and found by its UID", () => {
      const draft = createDraft({ $ref: mockProjectUid }, mockProjectRecord);
      const tasks = getDraftFields(mockRecordSchema, draft).find(
        ({ field }) => field.key === "tasks",
      );
      expect(tasks).toMatchObject({
        isReadOnly: true,
        relatedTo: mockProjectUid,
      });
    });

    it("tasks of a new project can be set", () => {
      const draft = createDraft({ type: "Project" });
      const tasks = getDraftFields(mockRecordSchema, draft).find(
        ({ field }) => field.key === "tasks",
      );
      expect(tasks).toMatchObject({ isReadOnly: false, relatedTo: undefined });
    });

    it("stored project does not offer shown, read-only, conditional or linked fields", () => {
      const draft = createDraft({ $ref: mockProjectUid }, mockProjectRecord);
      const shown = getDraftFields(mockRecordSchema, draft).map(
        ({ field }) => field.key,
      );
      const addable = getAddableFields(mockRecordSchema, draft, shown).map(
        ({ key }) => key as string,
      );
      expect({
        dueDate: addable.includes("dueDate"),
        others: [
          "title",
          "uid",
          "createdAt",
          "completedAt",
          "children",
          "tasks",
        ].filter((key) => addable.includes(key)),
      }).toEqual({ dueDate: true, others: [] });
    });

    it("added field keeps its place when it gets a value", () => {
      const draft = setDraftValue(
        mockRecordSchema,
        createDraft({ type: "Task" }),
        "email",
        "a@example.com",
      );
      const keys = getDraftFields(mockRecordSchema, draft, ["project", "email"])
        .map(({ field }) => field.key as string)
        .slice(-2);
      expect(keys).toEqual(["project", "email"]);
    });

    it("stored value outside the type stays visible", () =>
      expect(
        getFieldKeys({ $ref: mockTask2Record.uid }, mockTask2Record),
      ).toContain("project"));

    it("field outside the type stays visible after its value is cleared", () =>
      expect(
        getFieldKeys(
          { $ref: mockTask2Record.uid, project: null },
          { ...mockTask2Record, project: mockProjectUid },
        ),
      ).toContain("project"));
  });

  describe("problems", () => {
    it("new task without its required title is refused", () =>
      checkErrors({ type: "Task" }, undefined, {
        title: ["A value is required"],
      }));

    it("title change of a task with an invalid stored priority is accepted", () =>
      checkErrors(
        { $ref: mockTask1Uid, title: "Launch" },
        { ...mockTask1Record, priority: "p9" },
        {},
      ));

    it("cancelling a task without a reason is refused", () =>
      checkErrors(
        { $ref: mockTask1Uid, status: "cancelled" },
        mockTask1Record,
        { cancelReason: ["A value is required"] },
      ));

    it("old cancelled task without a reason can get a new title", () =>
      checkErrors(
        { $ref: mockTask1Uid, title: "Launch" },
        { ...mockTask1Record, status: "cancelled" },
        {},
      ));

    it("list that starts with the word insert is refused", () => {
      const draft = setDraftValue(
        mockRecordSchema,
        createDraft({ $ref: mockTask1Uid }, mockTask1Record),
        "tags",
        ["insert", "coin"],
      );
      expect(validateDraft(mockRecordSchema, draft)).toEqual({
        tags: ['A list cannot start with "insert"'],
      });
    });
  });
});
