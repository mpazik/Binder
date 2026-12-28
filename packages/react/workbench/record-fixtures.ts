import { fail, ok } from "@binder/utils";
import {
  createSchema,
  type EntityId,
  type EntityKey,
  type EntityType,
  type FieldChangesetInput,
  type Fieldset,
  GENESIS_VERSION,
  type RecordFieldDef,
  type RecordSchema,
  type TypeDef,
} from "@binder/repo/model";
import type {
  DataSource,
  StageSource,
  TransactionProposal,
} from "../src/index.ts";
import {
  createField,
  createSearch,
  mockRecords,
  mockSearch,
} from "./fixtures.ts";

const fields = [
  createField("Key", "plaintext", { plaintextFormat: "identifier" }),
  createField("Title", "plaintext"),
  createField("Status", "option", {
    default: "draft",
    options: [
      { key: "draft", name: "Draft" },
      { key: "active", name: "Active" },
      { key: "complete", name: "Complete" },
    ],
  }),
  createField("Outcome", "richtext", {
    richtextFormat: "block",
    when: { status: "complete" },
  }),
  createField("Due", "date"),
  createField("Labels", "option", {
    allowMultiple: true,
    options: [
      { key: "design", name: "Design" },
      { key: "content", name: "Content" },
      { key: "legal", name: "Legal" },
    ],
  }),
  createField("Owner", "relation", { range: ["Person" as EntityType] }),
  createField("Project", "relation", { range: ["Project" as EntityType] }),
  createField("Members", "relation", {
    allowMultiple: true,
    range: ["Person" as EntityType],
  }),
  createField("Tasks", "relation", {
    allowMultiple: true,
    inverseOf: "project" as EntityKey,
    range: ["Task" as EntityType],
  }),
] as RecordFieldDef[];

const createType = (name: string, typeFields: TypeDef["fields"]): TypeDef => ({
  id: 1 as EntityId,
  key: name as EntityType,
  name,
  fields: typeFields,
});

export const mockSchema = createSchema(fields, [
  createType("Task", [
    ["title", { required: true }],
    "status",
    ["outcome", { required: true }],
    "due",
    "labels",
    "owner",
  ]),
  createType("Person", [["title", { required: true }]]),
  createType("Project", [["title", { required: true }], "members", "tasks"]),
]) as RecordSchema;

export const mockTask: Fieldset = {
  uid: "0dddddddddd",
  key: "write-copy",
  type: "Task",
  title: "Write the copy",
  status: "active",
  due: "2024-03-25",
  labels: ["content"],
  owner: "0aaaaaaaaaa",
};

const mockOldTask: Fieldset = {
  uid: "0eeeeeeeeee",
  key: "old-banner",
  type: "Task",
  title: "Update the old banner",
  status: "draft",
  due: "2024-02-01",
  owner: "0bbbbbbbbbb",
};

export const mockProject: Fieldset = {
  ...mockRecords.find(({ key }) => key === "launch"),
  members: ["0aaaaaaaaaa", ["0bbbbbbbbbb", { role: "lead" }]],
};

const projectTasks: Fieldset[] = [
  ["0ffffffffff", "Choose a domain name", "complete"],
  ["0ggggggggg0", "Move the pages of the old site", "active"],
  ["0hhhhhhhhhh", "Tell the customers", "draft"],
].map(([uid, title, status]) => ({
  uid: uid!,
  type: "Task",
  title: title!,
  status: status!,
  project: mockProject.uid!,
}));

export const mockLinkedSearch = createSearch([...mockRecords, ...projectTasks]);

const stored = [...mockRecords, mockTask, mockOldTask];

export const mockDataSource: DataSource = {
  getRecordSchema: async () => ok(mockSchema),
  fetchEntity: async (ref) => {
    const record = stored.find(({ uid, key }) => uid === ref || key === ref);
    return record
      ? ok(record)
      : fail("entity-not-found", `Record not found: ${ref}`);
  },
  search: mockSearch,
  getVersion: async () => ok(GENESIS_VERSION.hash),
  transact: async () => ok({ warnings: [] }),
};

export const mockProposal: TransactionProposal = {
  message: "Plan the launch",
  records: [
    { type: "Person", key: "kim", title: "Kim Lee" },
    { $ref: "write-copy", status: "complete", owner: "kim" },
    { $ref: "old-banner", $delete: true },
  ],
};

export const mockStage: StageSource = {
  getRecordSchema: async () => ok(mockSchema),
  read: async () =>
    ok({
      hash: "3f23a3b0b6f11d7d",
      author: "agent",
      message: mockProposal.message,
      records: mockProposal.records,
    }),
  validate: async () => ok(undefined),
  fetchConfig: async () =>
    ok({ key: "due", type: "Field", name: "Due", dataType: "date" }),
  edit: async () => ok(undefined),
  apply: async () => ok({ warnings: [] }),
  discard: async () => ok(undefined),
};

export const mockMixedStage: StageSource = {
  ...mockStage,
  read: async () =>
    ok({
      hash: "daec4bb3112aa9fd",
      author: "agent",
      records: [{ $ref: "write-copy", title: "Write and check the copy" }],
      configs: [
        { $ref: "due", name: "Due date" },
        { type: "Field", key: "budget", name: "Budget", dataType: "integer" },
      ] as FieldChangesetInput[],
    }),
  validate: async () =>
    fail("stage-conflict", "The workspace changed", {
      data: { errors: [{ namespace: "record", index: 0, field: "title" }] },
    }),
};
