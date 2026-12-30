import { fail, ok } from "@binder/utils";
import {
  computeTextDiff,
  createSchema,
  type EntityId,
  type EntityKey,
  type EntityType,
  type FieldChangesetInput,
  type Fieldset,
  GENESIS_VERSION,
  type RecordFieldDef,
  type RecordSchema,
  type Transaction,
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

export const mockStoredSearch = createSearch(stored);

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

const oldNotes = `Pack light. Bring two shirts and the grey jacket.

## List
- Passport
- **Shoes** for the beach
- Charger`;

const newNotes = `Pack for a week. Bring four shirts, a rain jacket and a hat.

## List
- Passport and tickets
- **Boots** for the hills
- Charger`;

export const mockNotesTransaction = {
  hash: GENESIS_VERSION.hash,
  configs: {},
  records: {
    "0ppppppppp0": {
      uid: "0ppppppppp0",
      type: "Task",
      title: "Pack the bags",
      outcome: oldNotes,
    },
    "0eeeeeeeeee": { outcome: ["set", newNotes, oldNotes] },
    [mockTask.uid as string]: {
      outcome: ["diff", computeTextDiff(oldNotes, newNotes)],
    },
  },
} as unknown as Transaction;

export const mockTransaction = {
  hash: GENESIS_VERSION.hash,
  configs: {
    budget: {
      id: 90,
      uid: "0kkkkkkkkkk",
      key: "budget",
      type: "Field",
      name: "Budget",
      dataType: "integer",
    },
    due: { name: ["set", "Due date", "Due"] },
  },
  records: {
    "0jjjjjjjjjj": {
      id: 91,
      uid: "0jjjjjjjjjj",
      key: "kim",
      type: "Person",
      title: "Kim Lee",
    },
    [mockTask.uid as string]: {
      title: ["set", "Write and check the copy", "Write the copy"],
      status: ["set", "complete", "active"],
      outcome: [
        "diff",
        [
          ["retain", 24],
          ["delete", "two pages"],
          ["insert", "three pages"],
          ["retain", 40],
          ["insert", " The legal team agreed."],
        ],
      ],
      due: ["clear", "2024-03-25"],
      labels: [
        "seq",
        [
          ["remove", "content", 0],
          ["insert", "legal", 0],
        ],
      ],
      owner: "0aaaaaaaaaa",
    },
    [mockProject.uid as string]: {
      members: [
        "seq",
        [["patch", "0bbbbbbbbbb", { role: ["set", "reviewer", "lead"] }]],
      ],
    },
    "0mmmmmmmmmm": {
      id: ["clear", 92],
      uid: ["clear", "0mmmmmmmmmm"],
      type: ["clear", "Task"],
      title: ["clear", "Update the old banner"],
      status: ["clear", "draft"],
      labels: ["seq", [["remove", "design", 0]]],
    },
    "0nnnnnnnnnn": { status: ["set", "active", "draft"] },
  },
} as unknown as Transaction;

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
