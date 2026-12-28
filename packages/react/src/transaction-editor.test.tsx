import { describe, expect, it } from "bun:test";
import { fail, isErr, okVoid, throwIfError } from "@binder/utils";
import {
  type EntityChangesetInput,
  type KnowledgeGraph,
  openKnowledgeGraph,
} from "@binder/repo";
import type { EntityRef, FieldChangesetInput } from "@binder/repo/model";
import {
  getTestDatabase,
  mockTask1Key,
  mockTask1Uid,
  mockTask2Key,
  mockTransactionInitInput,
} from "@binder/repo/mocks";
import { render, screen, setupDom, userEvent } from "./dom.mock.ts";
import {
  type DataSource,
  setDraftValue,
  TransactionEditor,
  type TransactionProposal,
  useTransactionEditor,
} from "./index.ts";

const createSource = (kg: KnowledgeGraph): DataSource => ({
  getRecordSchema: kg.getRecordSchema,
  fetchEntity: (ref) => kg.fetchEntity(ref),
  search: (query) => kg.search(query),
  transact: async (input) => {
    const result = await kg.update({ author: "tester", ...input });
    return isErr(result) ? result : okVoid;
  },
});

const setup = async (
  proposal: TransactionProposal,
  override: Partial<DataSource> = {},
) => {
  const kg = openKnowledgeGraph(getTestDatabase());
  throwIfError(await kg.update(mockTransactionInitInput));
  const startVersion = throwIfError(await kg.version()).id;
  render(
    <TransactionEditor
      dataSource={{ ...createSource(kg), ...override }}
      proposal={proposal}
    />,
  );
  await screen.findByRole("button", { name: "Save" });
  return {
    kg,
    user: userEvent.setup(),
    updateElsewhere: async (input: FieldChangesetInput) =>
      throwIfError(
        await kg.update({
          author: "someone",
          records: [input as EntityChangesetInput<"record">],
        }),
      ),
    getRecord: async (key: string, fields: string[]) => {
      const record = throwIfError(await kg.fetchEntity(key as EntityRef));
      return Object.fromEntries(fields.map((field) => [field, record[field]]));
    },
    countTransactions: async () =>
      throwIfError(await kg.version()).id - startVersion,
  };
};

const save = () => screen.getByRole("button", { name: "Save" });
const getInput = (name: string, role = "textbox") =>
  screen.getByRole<HTMLInputElement>(role, { name });

describe("transaction editor", () => {
  setupDom();

  it("edited proposal is written only after Save is pressed", async () => {
    const { user, countTransactions } = await setup({
      records: [{ key: mockTask1Key, title: "Proposed title" }],
    });
    await user.type(getInput("Title"), " edited{Enter}");
    const beforeSave = await countTransactions();
    await user.click(save());
    await screen.findByText("Saved");
    expect([beforeSave, await countTransactions()]).toEqual([0, 1]);
  });

  it("new record filled by hand is created", async () => {
    const { user, getRecord } = await setup({ records: [{ type: "Task" }] });
    await user.type(getInput("Key"), "new-task");
    await user.type(getInput("Title"), "Write notes");
    await user.click(save());
    await screen.findByText("Saved");
    expect(await getRecord("new-task", ["title", "status"])).toEqual({
      title: "Write notes",
      status: "pending",
    });
  });

  it("linked new records are created in one transaction", async () => {
    const { user, kg, getRecord, countTransactions } = await setup({
      records: [
        { type: "Project", key: "site", title: "New site" },
        { type: "Task", key: "launch", title: "Launch", project: "site" },
      ],
    });
    await screen.findByRole("combobox", { name: "Project" });
    const projectTitleAndLink = await screen.findAllByDisplayValue("New site");
    expect(projectTitleAndLink.length).toBe(2);
    await user.click(save());
    await screen.findByText("Saved");
    const project = throwIfError(await kg.fetchEntity("site" as EntityRef));
    expect({
      launch: await getRecord("launch", ["project"]),
      transactions: await countTransactions(),
    }).toEqual({ launch: { project: project.uid }, transactions: 1 });
  });

  it("new record of the transaction can be linked by search", async () => {
    const { user, getRecord, kg } = await setup({
      records: [
        { type: "User", key: "kim", name: "Kim", email: "kim@example.com" },
        { key: mockTask1Key, title: "Changed" },
      ],
    });
    await user.type(getInput("Assigned To", "combobox"), "kim");
    await user.click(await screen.findByRole("option", { name: /Kim/ }));
    await user.click(save());
    await screen.findByText("Saved");
    const kim = throwIfError(await kg.fetchEntity("kim" as EntityRef));
    expect(await getRecord(mockTask1Key, ["assignedTo"])).toEqual({
      assignedTo: kim.uid,
    });
  });

  it("discarded change is left out while the other change is saved", async () => {
    const { user, getRecord } = await setup({
      records: [
        { key: mockTask1Key, title: "First" },
        { key: mockTask2Key, title: "Second" },
      ],
    });
    await user.click(
      screen.getByRole("button", { name: "Discard: Edit Task: First" }),
    );
    await user.click(save());
    await screen.findByText("Saved");
    expect([
      await getRecord(mockTask1Key, ["title"]),
      await getRecord(mockTask2Key, ["title"]),
    ]).toEqual([
      { title: "Implement user authentication" },
      { title: "Second" },
    ]);
  });

  it("undone change returns to the stored value and leaves nothing to save", async () => {
    const { user } = await setup({
      records: [{ key: mockTask1Key, title: "Proposed title" }],
    });
    await user.click(
      screen.getByRole("button", { name: "Undo change: Title" }),
    );
    expect({
      title: getInput("Title").value,
      focused: document.activeElement === getInput("Title"),
      isSaveDisabled: save().getAttribute("aria-disabled"),
    }).toEqual({
      title: "Implement user authentication",
      focused: true,
      isSaveDisabled: "true",
    });
  });

  it("proposal that clears the tags of a stored task removes all of them", async () => {
    const { user, getRecord } = await setup({
      records: [{ key: mockTask1Key, tags: null }],
    });
    await user.click(save());
    await screen.findByText("Saved");
    const { tags } = await getRecord(mockTask1Key, ["tags"]);
    expect(tags ?? []).toEqual([]);
  });

  it("link follows a new record whose key was corrected", async () => {
    const { user, kg, getRecord } = await setup({
      records: [
        { type: "Project", key: "site", title: "New site" },
        { type: "Task", key: "launch", title: "Launch", project: "site" },
      ],
    });
    const projectKey = screen.getAllByRole("textbox", { name: "Key" })[0]!;
    await user.clear(projectKey);
    await user.type(projectKey, "website");
    await user.click(save());
    await screen.findByText("Saved");
    const project = throwIfError(await kg.fetchEntity("website" as EntityRef));
    expect(await getRecord("launch", ["project"])).toEqual({
      project: project.uid,
    });
  });

  it("link to a discarded new record blocks the save until it is cleared", async () => {
    const { user, getRecord, countTransactions } = await setup({
      records: [
        { type: "Project", key: "site", title: "New site" },
        { type: "Task", key: "launch", title: "Launch", project: "site" },
      ],
    });
    await user.click(
      screen.getByRole("button", { name: "Discard: New Project: New site" }),
    );
    await user.click(save());
    const problem = screen.queryAllByText("The linked record was discarded");
    const afterFirst = await countTransactions();
    await user.click(screen.getByRole("button", { name: "Clear Project" }));
    await user.click(save());
    await screen.findByText("Saved");
    const { project } = await getRecord("launch", ["project"]);
    expect({
      problems: problem.length,
      afterFirst,
      project: project ?? null,
    }).toEqual({ problems: 1, afterFirst: 0, project: null });
  });

  it("two new records with the same key are refused", async () => {
    const { user, countTransactions } = await setup({
      records: [
        { type: "Task", key: "same", title: "First" },
        { type: "Task", key: "same", title: "Second" },
      ],
    });
    await user.click(save());
    const errors = await screen.findAllByText("Another record has this key");
    expect([errors.length, await countTransactions()]).toEqual([2, 0]);
  });

  it("changes and saves made in one event are all kept and saved once", async () => {
    const kg = openKnowledgeGraph(getTestDatabase());
    throwIfError(await kg.update(mockTransactionInitInput));
    const startVersion = throwIfError(await kg.version()).id;
    const Host = () => {
      const editor = useTransactionEditor({
        dataSource: createSource(kg),
        proposal: { records: [{ key: mockTask1Key }] },
      });
      if (editor.status === "loading" || editor.status === "failed")
        return null;
      const { schema, records, change, save } = editor;
      const { draft } = records[0]!;
      const act = () => {
        change(0, setDraftValue(schema, draft, "title", "New title"));
        change(0, setDraftValue(schema, draft, "priority", "high"));
        void save();
        void save();
      };
      return <button onClick={act}>{editor.status}</button>;
    };
    render(<Host />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "editing" }));
    await screen.findByRole("button", { name: "saved" });
    const task = throwIfError(await kg.fetchEntity(mockTask1Uid));
    expect({
      title: task.title,
      priority: task.priority,
      transactions: throwIfError(await kg.version()).id - startVersion,
    }).toEqual({ title: "New title", priority: "high", transactions: 1 });
  });

  it("new task without a title is refused on save but not marked before", async () => {
    const { user, countTransactions } = await setup({
      records: [{ type: "Task" }],
    });
    const before = screen.queryByText("A value is required");
    await user.click(save());
    expect({
      before,
      after: screen.getByText("A value is required").textContent,
      transactions: await countTransactions(),
    }).toEqual({ before: null, after: "A value is required", transactions: 0 });
  });

  it("field changed by someone else is replaced only after a second save", async () => {
    const { user, updateElsewhere, getRecord } = await setup({
      records: [{ key: mockTask1Key, title: "Mine" }],
    });
    await updateElsewhere({ $ref: mockTask1Uid, title: "Theirs" });
    await user.click(save());
    await screen.findByText(/Someone changed this to "Theirs"/);
    const afterFirst = await getRecord(mockTask1Key, ["title"]);
    await user.click(save());
    await screen.findByText("Saved");
    expect([afterFirst, await getRecord(mockTask1Key, ["title"])]).toEqual([
      { title: "Theirs" },
      { title: "Mine" },
    ]);
  });

  it("someone else's change to another field is kept", async () => {
    const { user, updateElsewhere, getRecord } = await setup({
      records: [{ key: mockTask1Key, title: "Mine" }],
    });
    await updateElsewhere({ $ref: mockTask1Uid, priority: "high" });
    await user.click(save());
    await screen.findByText("Saved");
    expect(await getRecord(mockTask1Key, ["title", "priority"])).toEqual({
      title: "Mine",
      priority: "high",
    });
  });

  it("new record with the key of a stored record is refused", async () => {
    const { user, countTransactions } = await setup({
      records: [{ type: "Task", title: "New" }],
    });
    await user.type(getInput("Key"), mockTask2Key);
    await user.click(save());
    await screen.findByText("Another record has this key");
    expect(await countTransactions()).toBe(0);
  });

  it("new user with the email of another user is refused", async () => {
    const email = "kim@example.com";
    const { user, updateElsewhere } = await setup({
      records: [
        { key: mockTask1Key, title: "Changed" },
        { type: "User", name: "Kim", email },
      ],
    });
    await updateElsewhere({ type: "User", name: "Kim Lee", email });
    await user.click(save());
    await screen.findByText("Nothing was saved. Correct the marked fields.");
    expect(getInput("Email").getAttribute("aria-invalid")).toBe("true");
  });

  it("failed save keeps the edits", async () => {
    const { user } = await setup(
      { records: [{ key: mockTask1Key, title: "Mine" }] },
      { transact: async () => fail("connection-failed", "No connection") },
    );
    await user.click(save());
    await screen.findByText("No connection");
    expect({
      title: getInput("Title").value,
      isReadOnly: getInput("Title").readOnly,
    }).toEqual({ title: "Mine", isReadOnly: false });
  });

  describe("proposals that do not open", () => {
    const checkFailure = async (
      records: FieldChangesetInput[],
      message: string,
    ) => {
      const kg = openKnowledgeGraph(getTestDatabase());
      throwIfError(await kg.update(mockTransactionInitInput));
      render(
        <TransactionEditor
          dataSource={createSource(kg)}
          proposal={{ records }}
        />,
      );
      expect((await screen.findByRole("alert")).textContent).toBe(message);
    };

    it("change to a record that does not exist is refused", () =>
      checkFailure(
        [{ $ref: "missing", title: "New" }],
        "Record not found: missing",
      ));

    it("two new records with the same uid are refused", () =>
      checkFailure(
        [
          { type: "Task", uid: "0aaaaaaaaaa", title: "First" },
          { type: "Task", uid: "0aaaaaaaaaa", title: "Second" },
        ],
        'The proposal contains the record "0aaaaaaaaaa" more than once',
      ));
  });
});
