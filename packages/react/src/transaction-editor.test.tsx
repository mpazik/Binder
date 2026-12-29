import { describe, expect, it } from "bun:test";
import type { UserEvent } from "@testing-library/user-event";
import {
  createError,
  type ErrorObject,
  fail,
  isErr,
  ok,
  throwIfError,
} from "@binder/utils";
import {
  type EntityChangesetInput,
  type KnowledgeGraph,
  openKnowledgeGraph,
} from "@binder/repo";
import type { EntityRef, FieldChangesetInput } from "@binder/repo/model";
import {
  getTestDatabase,
  mockProjectKey,
  mockProjectUid,
  mockTask1Key,
  mockTask1Uid,
  mockTask2Key,
  mockTask2Record,
  mockTransactionInitInput,
} from "@binder/repo/mocks";
import {
  render,
  screen,
  setupDom,
  userEvent,
  waitFor,
  within,
} from "./dom.mock.ts";
import {
  type DataSource,
  setDraftValue,
  TransactionEditor,
  type TransactionEditorProps,
  type TransactionProposal,
  type UnsavedChanges,
  useTransactionEditor,
} from "./index.ts";

const createSource = (kg: KnowledgeGraph): DataSource => ({
  getRecordSchema: kg.getRecordSchema,
  fetchEntity: (ref) => kg.fetchEntity(ref),
  search: (query) => kg.search(query),
  getVersion: async () => {
    const version = await kg.version();
    return isErr(version) ? version : ok(version.data.hash);
  },
  transact: async ({ previous, ...input }) => {
    const warnings: ErrorObject[] = [];
    const result = await kg.update(
      { author: "tester", ...input },
      { previous, onSubscriberError: (error) => warnings.push(error) },
    );
    return isErr(result) ? result : ok({ warnings });
  },
});

const setup = async (
  proposal: TransactionProposal,
  overrideTransact?: (
    transact: DataSource["transact"],
    kg: KnowledgeGraph,
  ) => DataSource["transact"],
  fields?: TransactionEditorProps["fields"],
) => {
  const kg = openKnowledgeGraph(getTestDatabase());
  throwIfError(await kg.update(mockTransactionInitInput));
  const startVersion = throwIfError(await kg.version()).id;
  const source = createSource(kg);
  const transact = overrideTransact?.(source.transact, kg) ?? source.transact;
  render(
    <TransactionEditor
      dataSource={{ ...source, transact }}
      proposal={proposal}
      fields={fields}
    />,
  );
  await screen.findByRole("form", { name: "Changes" });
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

const save = () => screen.getByRole("button", { name: /^Save( all)?$/ });
const openForms = async (user: UserEvent) => {
  for (const button of screen.queryAllByRole("button", { name: /^Edit: / }))
    await user.click(button);
};
const getRows = () =>
  [...document.querySelectorAll('[data-slot="binder-record-change"]')].map(
    (row) => [
      row.querySelector("dt")?.textContent,
      row.querySelector("dd")?.textContent,
    ],
  );
const getLabels = () =>
  [...document.querySelectorAll('[data-slot="binder-field-label"]')].map(
    (label) => label.textContent?.replace(" *", ""),
  );
const getInput = (name: string, role = "textbox") =>
  screen.getByRole<HTMLInputElement>(role, { name });

describe("transaction editor", () => {
  setupDom();

  it("edited proposal is written only after Save is pressed", async () => {
    const { user, countTransactions } = await setup({
      records: [{ key: mockTask1Key, title: "Proposed title" }],
    });
    await openForms(user);
    await user.type(getInput("Title"), " edited{Enter}");
    const beforeSave = await countTransactions();
    await user.click(save());
    await screen.findByText("Saved");
    expect([beforeSave, await countTransactions()]).toEqual([0, 1]);
  });

  it("stored record offers to save only once something changed", async () => {
    const { user } = await setup({ records: [{ key: mockTask1Key }] });
    const before = screen.queryByRole("button", { name: "Save" });
    await user.type(getInput("Title"), "!");
    expect({ before, after: save().textContent }).toEqual({
      before: null,
      after: "Save",
    });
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

  it("record to delete shows the values that would be lost", async () => {
    const { user } = await setup({
      records: [{ $ref: mockTask1Key, $delete: true }],
    });
    await user.click(screen.getByRole("button", { name: /^Show values/ }));
    const label = screen.getByText("Description");
    expect(label.nextElementSibling?.textContent).toBe(
      "Add login and registration functionality with JWT tokens",
    );
  });

  it("status changed by a proposal still shows the stored status", async () => {
    await setup({ records: [{ key: mockTask1Key, status: "active" }] });
    expect(getRows()).toEqual([["Status", "PendingActive"]]);
  });

  it("linked new records are created in one transaction", async () => {
    const { user, kg, getRecord, countTransactions } = await setup({
      records: [
        { type: "Project", key: "site", title: "New site" },
        { type: "Task", key: "launch", title: "Launch", project: "site" },
      ],
    });
    await waitFor(() =>
      expect(getRows()).toContainEqual(["Project", "New site"]),
    );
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
    await openForms(user);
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
      screen.getByRole("button", { name: "Discard: Change Task: First" }),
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
    await openForms(user);
    await user.click(
      screen.getByRole("button", { name: "Undo change: Title" }),
    );
    expect({
      title: getInput("Title").value,
      focused: document.activeElement === getInput("Title"),
      saveButton: screen.queryByRole("button", { name: "Save" }),
    }).toEqual({
      title: "Implement user authentication",
      focused: true,
      saveButton: null,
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
    await openForms(user);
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

  describe("unsaved changes", () => {
    const setupReports = async (
      proposal: TransactionProposal,
      transact?: DataSource["transact"],
    ) => {
      const kg = openKnowledgeGraph(getTestDatabase());
      throwIfError(await kg.update(mockTransactionInitInput));
      const source = createSource(kg);
      const reports: (UnsavedChanges | null)[] = [];
      const { unmount } = render(
        <TransactionEditor
          dataSource={{ ...source, transact: transact ?? source.transact }}
          proposal={proposal}
          onUnsavedChange={(unsaved) => reports.push(unsaved)}
        />,
      );
      await screen.findByRole("form", { name: "Changes" });
      return { user: userEvent.setup(), reports, unmount };
    };
    const task = { records: [{ $ref: mockTask1Key }] };

    it("text typed and deleted again leaves nothing to lose", async () => {
      const { user, reports } = await setupReports(task);
      await user.type(getInput("Title"), "ab");
      await user.keyboard("{Backspace}{Backspace}");
      expect(reports).toEqual(["edited", null]);
    });

    it("proposal and new record that nobody touched are not reported", async () => {
      const { reports } = await setupReports({
        message: "Plan",
        records: [
          { $ref: mockTask1Key, title: "Proposed" },
          { type: "Task", title: "New" },
        ],
      });
      expect(reports).toEqual([]);
    });

    it("discarding a record of a proposal counts as an edit", async () => {
      const { user, reports } = await setupReports({
        records: [
          { $ref: mockTask1Key, title: "Proposed" },
          { type: "Task", title: "New" },
        ],
      });
      await user.click(
        screen.getByRole("button", { name: "Discard: New Task: New" }),
      );
      expect(reports).toEqual(["edited"]);
    });

    it("save is unconfirmed until its answer arrives", async () => {
      const { promise, resolve } =
        Promise.withResolvers<Awaited<ReturnType<DataSource["transact"]>>>();
      const { user, reports } = await setupReports(task, () => promise);
      await user.type(getInput("Title"), "!");
      await user.click(save());
      const beforeAnswer = [...reports];
      resolve(ok({ warnings: [] }));
      await screen.findByText("Saved");
      expect({ beforeAnswer, afterAnswer: reports.at(-1) }).toEqual({
        beforeAnswer: ["edited", "unconfirmed"],
        afterAnswer: null,
      });
    });

    it("editor closed during a save reports nothing to lose and ignores the later failure", async () => {
      const { promise, resolve } =
        Promise.withResolvers<Awaited<ReturnType<DataSource["transact"]>>>();
      const { user, reports, unmount } = await setupReports(
        task,
        () => promise,
      );
      await user.type(getInput("Title"), "!");
      await user.click(save());
      unmount();
      resolve(fail("connection-failed", "No connection"));
      await promise;
      await new Promise((done) => setTimeout(done, 20));
      expect(reports).toEqual(["edited", "unconfirmed", null]);
    });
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
      if (!("records" in editor)) return null;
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
    await openForms(user);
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
      () => async () => fail("connection-failed", "No connection"),
    );
    await user.click(save());
    await screen.findByText("No connection");
    await openForms(user);
    await user.type(getInput("Title"), " again");
    expect(getInput("Title").value).toBe("Mine again");
  });

  describe("save that does not go smoothly", () => {
    const proposal = { records: [{ key: mockTask1Key, title: "Mine" }] };
    const lostAnswer = () =>
      fail("transaction-unconfirmed", "The server does not respond");

    const saveElsewhereBetweenCheckAndSave =
      (change: FieldChangesetInput) =>
      (transact: DataSource["transact"], kg: KnowledgeGraph) => {
        let isFirst = true;
        const interrupted: DataSource["transact"] = async (input) => {
          if (isFirst)
            throwIfError(
              await kg.update({
                author: "someone",
                records: [change as EntityChangesetInput<"record">],
              }),
            );
          isFirst = false;
          return transact(input);
        };
        return interrupted;
      };

    it("answer lost once after the save leads to one transaction", async () => {
      let calls = 0;
      const { user, countTransactions } = await setup(
        proposal,
        (transact) => async (input) => {
          const result = await transact(input);
          calls += 1;
          return calls === 1 ? lostAnswer() : result;
        },
      );
      await user.click(save());
      await screen.findByText("Saved");
      expect({ calls, saved: await countTransactions() }).toEqual({
        calls: 2,
        saved: 1,
      });
    });

    it("connection that stays down locks the records until a new try finds the save", async () => {
      let isDown = true;
      const { user, countTransactions } = await setup(
        proposal,
        (transact) => async (input) => {
          const result = await transact(input);
          return isDown ? lostAnswer() : result;
        },
      );
      await user.click(save());
      const tryAgain = await screen.findByRole(
        "button",
        { name: "Try again" },
        { timeout: 4000 },
      );
      const isLocked = document
        .querySelector('[data-slot="binder-transaction-record"]')
        ?.hasAttribute("inert");
      isDown = false;
      await user.click(tryAgain);
      await screen.findByText("Saved");
      expect({ isLocked, saved: await countTransactions() }).toEqual({
        isLocked: true,
        saved: 1,
      });
    });

    it("change of another field that arrives just before the save is kept", async () => {
      const { user, getRecord } = await setup(
        proposal,
        saveElsewhereBetweenCheckAndSave({
          $ref: mockTask1Uid,
          priority: "high",
        }),
      );
      await user.click(save());
      await screen.findByText("Saved");
      expect(await getRecord(mockTask1Key, ["title", "priority"])).toEqual({
        title: "Mine",
        priority: "high",
      });
    });

    it("change of the same field that arrives just before the save is not overwritten", async () => {
      const { user, getRecord } = await setup(
        proposal,
        saveElsewhereBetweenCheckAndSave({
          $ref: mockTask1Uid,
          title: "Theirs",
        }),
      );
      await user.click(save());
      await screen.findByText(/Someone changed this to "Theirs"/);
      expect(await getRecord(mockTask1Key, ["title"])).toEqual({
        title: "Theirs",
      });
    });

    it("file that cannot be written after the save is reported with advice", async () => {
      const { user } = await setup(proposal, (transact) => async (input) => {
        const result = await transact(input);
        const warning = createError("file-failed", "Cannot write task.md.", {
          suggestion: "Check the folder.",
        });
        return isErr(result) ? result : ok({ warnings: [warning] });
      });
      await user.click(save());
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe(
        "Saved, but a step after it failed:Cannot write task.md.Check the folder.",
      );
    });
  });

  it("project lists its stored task and a new task of the same transaction", async () => {
    await setup({
      records: [
        { $ref: mockProjectKey },
        { type: "Task", title: "New task", project: mockProjectKey },
      ],
    });
    const list = await screen.findByRole("group", { name: "Tasks" });
    await within(list).findByText("New task");
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["New task", mockTask2Record.title]);
  });

  it("fields and types without a name are shown by their key", async () => {
    const kg = openKnowledgeGraph(getTestDatabase());
    throwIfError(
      await kg.update({
        author: "tester",
        configs: [
          { type: "Field", key: "moodScore", dataType: "integer" },
          { type: "Field", key: "weather", dataType: "plaintext" },
          { type: "Field", key: "sleepHours", dataType: "integer" },
          { type: "Type", key: "Day", fields: ["moodScore"] },
        ],
      }),
    );
    render(
      <TransactionEditor
        dataSource={createSource(kg)}
        proposal={{ records: [{ type: "Day" }] }}
      />,
    );
    await screen.findByText("New Day");
    await userEvent
      .setup()
      .type(screen.getByRole("combobox", { name: "Add field" }), "weath");
    const option = await screen.findByRole("option", { name: "weather" });
    expect([...getLabels(), option.textContent]).toEqual([
      "Key",
      "moodScore",
      "weather",
    ]);
  });

  describe("added field", () => {
    const getAddField = () =>
      screen.queryByRole("combobox", { name: "Add field" });
    const addField = async (user: UserEvent, name: string) => {
      await user.type(getAddField()!, name);
      await user.click(await screen.findByRole("option", { name }));
    };

    it("task without a project gets one, and the new field has the focus", async () => {
      const { user, getRecord } = await setup({
        records: [{ $ref: mockTask1Key }],
      });
      const before = screen.queryByRole("combobox", { name: "Project" });
      await addField(user, "Project");
      const project = screen.getByRole("combobox", { name: "Project" });
      const isFocused = document.activeElement === project;
      await user.type(project, "binder");
      await user.click(await screen.findByRole("option", { name: /Binder/ }));
      await user.click(save());
      await screen.findByText("Saved");
      expect({
        before,
        isFocused,
        saved: await getRecord(mockTask1Key, ["project"]),
      }).toEqual({
        before: null,
        isFocused: true,
        saved: { project: mockProjectUid },
      });
    });

    it("field that stays empty is nothing to save", async () => {
      const { user } = await setup({ records: [{ $ref: mockTask1Key }] });
      await addField(user, "Project");
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    });

    it("host that picks the fields gets no other ones", async () => {
      await setup({ records: [{ $ref: mockTask1Key }] }, undefined, {
        Task: ["title"],
      });
      expect(getAddField()).toBeNull();
    });
  });

  it("saved record is shown as text", async () => {
    const { user } = await setup({
      records: [{ key: mockTask1Key, title: "New title" }],
    });
    await user.click(save());
    await screen.findByText("Saved");
    expect({
      titles: screen.getAllByText("New title").length,
      controls: document.querySelectorAll("input, select, textarea").length,
    }).toEqual({ titles: 1, controls: 0 });
  });

  describe("review of a proposal", () => {
    it("stored task lists only its changes until the form is opened", async () => {
      const { user } = await setup({
        records: [{ key: mockTask1Key, status: "active" }],
      });
      const review = getRows();
      await openForms(user);
      expect({ review, form: getLabels().includes("Priority") }).toEqual({
        review: [["Status", "PendingActive"]],
        form: true,
      });
    });

    it("changed title is shown once, beside the stored one", async () => {
      await setup({ records: [{ key: mockTask1Key, title: "New title" }] });
      expect({
        heading: screen.getByRole("heading").textContent,
        rows: getRows(),
      }).toEqual({
        heading: "Change TaskImplement user authenticationNew title",
        rows: [],
      });
    });

    it("changed list shows only the removed and the added tags", async () => {
      await setup({
        records: [{ key: mockTask1Key, tags: ["important", "web"] }],
      });
      expect(getRows()).toEqual([["Tags", "urgent+web"]]);
    });

    it("undone change leaves the review and nothing to save", async () => {
      const { user } = await setup({
        records: [{ key: mockTask1Key, status: "active" }],
      });
      await user.click(
        screen.getByRole("button", { name: "Undo change: Status" }),
      );
      expect({
        rows: getRows(),
        note: screen.queryByText("No changes") !== null,
        focused: document.activeElement?.tagName,
        saveButton: screen.queryByRole("button", { name: "Save" }),
      }).toEqual({
        rows: [],
        note: true,
        focused: "SECTION",
        saveButton: null,
      });
    });

    it("task opened without a proposal starts as a form", async () => {
      await setup({ records: [{ key: mockTask1Key }] });
      expect(getLabels()).toContain("Priority");
    });

    it("new task lists its values without the defaults", async () => {
      await setup({ records: [{ type: "Task", title: "New", tags: ["web"] }] });
      expect(getRows()).toEqual([["Tags", "web"]]);
    });

    it("missing required title is marked, and a failed save opens the form", async () => {
      const { user } = await setup({
        records: [{ type: "Task", tags: ["web"] }],
      });
      const review = getRows();
      await user.click(save());
      expect({
        review,
        isInvalid: getInput("Title").getAttribute("aria-invalid"),
      }).toEqual({
        review: [
          ["Title", "Required"],
          ["Tags", "web"],
        ],
        isInvalid: "true",
      });
    });

    it("unchanged task beside a new project and a deleted task is left out of the summary", async () => {
      await setup({
        records: [
          { type: "Project", key: "site", title: "New site" },
          { key: mockTask1Key },
          { $ref: mockTask2Key, $delete: true },
        ],
      });
      expect(screen.getByText(/^Saved together/).textContent).toBe(
        "Saved together: 1 new, 1 deleted",
      );
    });
  });

  describe("picked fields", () => {
    const setupPicked = (record: FieldChangesetInput) =>
      setup({ records: [record] }, undefined, { Task: ["priority", "title"] });

    it("form of a task without changes shows only its priority and title", async () => {
      await setupPicked({ key: mockTask1Key });
      expect(getLabels()).toEqual(["Priority", "Title"]);
    });

    it("review shows the picked priority beside the proposed status", async () => {
      await setupPicked({ key: mockTask1Key, status: "active" });
      expect(getRows()).toEqual([
        ["Priority", "Medium"],
        ["Status", "PendingActive"],
      ]);
    });

    it("status that was not picked stays in the form when its change is undone", async () => {
      const { user } = await setupPicked({
        key: mockTask1Key,
        status: "active",
      });
      await openForms(user);
      await user.click(
        screen.getByRole("button", { name: "Undo change: Status" }),
      );
      expect(document.activeElement).toBe(getInput("Status", "combobox"));
    });

    it("form of a new task hides defaults but shows a proposed status", async () => {
      const { user } = await setupPicked({
        type: "Task",
        title: "New",
        status: "active",
      });
      await openForms(user);
      expect(getLabels()).toEqual(["Priority", "Title", "Status"]);
    });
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
