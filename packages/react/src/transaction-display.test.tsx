import { describe, expect, it } from "bun:test";
import { fail, throwIfError } from "@binder/utils";
import { type ChangesetsInput, openKnowledgeGraph } from "@binder/repo";
import type { Fieldset, Transaction } from "@binder/repo/model";
import {
  getTestDatabase,
  mockProjectUid,
  mockTask1Uid,
  mockTask2Uid,
  mockTransactionInitInput,
} from "@binder/repo/mocks";
import { cleanup, render, screen, setupDom, waitFor } from "./dom.mock.ts";
import {
  type DataSource,
  type FieldDisplayProps,
  type RecordItemProps,
  TransactionDisplay,
} from "./index.ts";

const setup = async () => {
  const kg = openKnowledgeGraph(getTestDatabase());
  throwIfError(await kg.update(mockTransactionInitInput));
  const dataSource: Pick<DataSource, "getRecordSchema" | "search"> = {
    getRecordSchema: kg.getRecordSchema,
    search: (query) => kg.search(query),
  };
  return {
    dataSource,
    commit: async (records: Fieldset[], configs: Fieldset[] = []) => {
      const saved = throwIfError(
        await kg.update({
          author: "tester",
          records: records as ChangesetsInput<"record">,
          configs: configs as ChangesetsInput<"config">,
        }),
      );
      return throwIfError(await kg.fetchTransaction(saved.hash));
    },
  };
};

const show = async (
  transaction: Transaction,
  dataSource: Pick<DataSource, "getRecordSchema" | "search">,
) => {
  render(
    <TransactionDisplay
      transaction={transaction}
      dataSource={dataSource}
      getRecordHref={(uid) => `#${uid}`}
    />,
  );
  const sections = await screen.findAllByRole("region");
  return sections.map((section) => ({
    heading: [...section.querySelectorAll("h3 > span")].map(
      (part) => part.textContent,
    ),
    href: section.querySelector("h3 a")?.getAttribute("href") ?? null,
    rows: Object.fromEntries(
      [...section.querySelectorAll('[data-slot="binder-record-change"]')].map(
        (row) => [
          row.querySelector("dt")!.textContent,
          [...row.querySelectorAll("del, ins")].length > 0
            ? [...row.querySelectorAll("del, ins")].map(
                (part) => `${part.tagName.toLowerCase()} ${part.textContent}`,
              )
            : row.querySelector("dd")!.textContent,
        ],
      ),
    ),
  }));
};

const newTask = {
  type: "Task",
  uid: "_shownTask1",
  key: "shown",
  title: "Plan the trip",
  tags: ["home", "travel"],
};

describe("transaction display", () => {
  setupDom();

  it("update of a record that changed again later shows the old and new values of that update", async () => {
    const { commit, dataSource } = await setup();
    const transaction = await commit([
      { $ref: mockTask1Uid, title: "Second", status: "active" },
    ]);
    await commit([{ $ref: mockTask1Uid, title: "Third", status: "complete" }]);
    expect(await show(transaction, dataSource)).toEqual([
      {
        heading: ["Change Task", "Implement user authenticationSecond"],
        href: `#${mockTask1Uid}`,
        rows: { Status: ["del Pending", "ins Active"] },
      },
    ]);
  });

  it("update that adds one tag and removes another leaves out the unchanged tag and shows the current title", async () => {
    const { commit, dataSource } = await setup();
    const transaction = await commit([
      {
        $ref: mockTask1Uid,
        tags: [
          ["remove", "urgent"],
          ["insert", "later"],
        ],
      },
    ]);
    await commit([{ $ref: mockTask1Uid, title: "Current title" }]);
    expect(await show(transaction, dataSource)).toEqual([
      {
        heading: ["Change Task", "Current title"],
        href: `#${mockTask1Uid}`,
        rows: { Tags: ["del urgent", "ins +later"] },
      },
    ]);
  });

  it("text changed in two places shows both changes with an ellipsis for the text between them", async () => {
    const { commit, dataSource } = await setup();
    const transaction = await commit([
      {
        $ref: mockTask1Uid,
        description: "Add login functionality with tokens",
      },
    ]);
    const [record] = await show(transaction, dataSource);
    expect({
      rows: record!.rows,
      text: document.querySelector("dd")!.textContent,
    }).toEqual({
      rows: { Description: ["del and registration ", "del JWT "] },
      text: " … and registration  … JWT ",
    });
  });

  it("changed role of a linked record shows the link with the old and new role", async () => {
    const { commit, dataSource } = await setup();
    await commit([
      { $ref: mockTask2Uid, owners: [[mockProjectUid, { role: "lead" }]] },
    ]);
    const transaction = await commit([
      {
        $ref: mockTask2Uid,
        owners: ["patch", mockProjectUid, { role: "reviewer" }],
      },
    ]);
    const [record] = await show(transaction, dataSource);
    await screen.findByText("Binder System");
    expect({
      rows: record!.rows,
      text: document.querySelector("dd")!.textContent,
    }).toEqual({
      rows: { Owners: ["del lead", "ins reviewer"] },
      text: "Binder SystemRole: leadreviewer",
    });
  });

  it("created and deleted record shows all its values in both transactions, without a link", async () => {
    const { commit, dataSource } = await setup();
    const created = await commit([newTask]);
    const deleted = await commit([{ $ref: newTask.uid, $delete: true }]);
    const rows = {
      Status: "Pending",
      Priority: "Medium",
      Tags: "hometravel",
      Key: "shown",
    };
    const shownCreated = await show(created, dataSource);
    cleanup();
    expect([shownCreated, await show(deleted, dataSource)]).toEqual([
      [{ heading: ["New Task", newTask.title], href: null, rows }],
      [{ heading: ["Delete Task", newTask.title], href: null, rows }],
    ]);
  });

  it("update of a record that was deleted later shows its UID instead of its title", async () => {
    const { commit, dataSource } = await setup();
    await commit([newTask]);
    const transaction = await commit([{ $ref: newTask.uid, priority: "high" }]);
    await commit([{ $ref: newTask.uid, $delete: true }]);
    expect(await show(transaction, dataSource)).toEqual([
      {
        heading: ["Change record", newTask.uid],
        href: null,
        rows: { Priority: ["del Medium", "ins High"] },
      },
    ]);
  });

  it("heading of a renamed task uses the record item of the host for the new title only", async () => {
    const { commit, dataSource } = await setup();
    const transaction = await commit([
      { $ref: mockTask1Uid, title: "New title" },
    ]);
    const HostLink = ({ record, label }: RecordItemProps) => (
      <button>{`${label} (${String(record.uid)})`}</button>
    );
    render(
      <TransactionDisplay
        transaction={transaction}
        dataSource={dataSource}
        recordItems={{ Task: HostLink }}
      />,
    );
    const heading = await screen.findByRole("heading");
    expect({
      stored: heading.querySelector("del")!.textContent,
      link: heading.querySelector("ins button")!.textContent,
    }).toEqual({
      stored: "Implement user authentication",
      link: `New title (${mockTask1Uid})`,
    });
  });

  it("removed title is replaced by the key of the task in the heading", async () => {
    const { dataSource } = await setup();
    const transaction = {
      hash: "removed-title",
      configs: {},
      records: { [mockTask1Uid]: { title: ["clear", "Old title"] } },
    } as unknown as Transaction;
    const [record] = await show(transaction, dataSource);
    expect(record!.heading).toEqual([
      "Change Task",
      "Old titletask-implement-user-auth",
    ]);
  });

  describe("workspace changed while the transaction is open", () => {
    const setupOpen = async () => {
      const { commit, dataSource } = await setup();
      await commit([newTask]);
      const transaction = await commit([
        { $ref: mockTask2Uid, status: "active", owners: [mockProjectUid] },
        { $ref: newTask.uid, priority: "high" },
      ]);
      const create = (
        workspaceVersion: number,
        source: typeof dataSource = dataSource,
      ) => (
        <TransactionDisplay
          transaction={transaction}
          dataSource={source}
          workspaceVersion={workspaceVersion}
          getRecordHref={(uid) => `#${uid}`}
        />
      );
      const { rerender } = render(create(1));
      await screen.findByText("Binder System");
      await commit([
        { $ref: mockTask2Uid, title: "Renamed task" },
        { $ref: mockProjectUid, title: "Renamed project" },
        { $ref: newTask.uid, $delete: true },
      ]);
      return {
        dataSource,
        refresh: (source?: typeof dataSource) => rerender(create(2, source)),
      };
    };
    const getLinks = () =>
      screen.getAllByRole("link").map((link) => link.textContent);
    const oldLinks = [
      newTask.title,
      "Implement schema generator",
      "Binder System",
    ];

    it("renamed task and project keep their old names until the new ones are read, and a deleted task loses its link", async () => {
      const { refresh } = await setupOpen();
      refresh();
      const linksDuringRefresh = getLinks();
      await screen.findByText("Renamed task");
      await screen.findByText("Renamed project");
      expect({
        linksDuringRefresh,
        links: getLinks(),
        deleted: screen.getAllByRole("heading")[0]!.textContent,
      }).toEqual({
        linksDuringRefresh: oldLinks,
        links: ["Renamed task", "Renamed project"],
        deleted: `Change record${newTask.uid}`,
      });
    });

    it("workspace that cannot be read again leaves the old names and links visible without an error", async () => {
      const { dataSource, refresh } = await setupOpen();
      let reads = 0;
      refresh({
        ...dataSource,
        search: async () => {
          reads += 1;
          return fail("offline", "The server does not respond");
        },
      });
      await waitFor(() => expect(reads).toBe(2));
      expect({
        links: getLinks(),
        alert: screen.queryByRole("alert"),
      }).toEqual({ links: oldLinks, alert: null });
    });
  });

  it("replaced status and first due date are shown by the components of the host, and the missing old date as not set", async () => {
    const { commit, dataSource } = await setup();
    const transaction = await commit([
      { $ref: mockTask1Uid, status: "active", dueDate: "2026-01-02" },
    ]);
    const Marked = ({ value }: Omit<FieldDisplayProps, "displays">) => (
      <b>{`<${String(value)}>`}</b>
    );
    render(
      <TransactionDisplay
        transaction={transaction}
        dataSource={dataSource}
        displays={{ option: Marked, date: Marked }}
      />,
    );
    await screen.findByRole("heading");
    expect(
      [...document.querySelectorAll("dd")].map(
        ({ textContent }) => textContent,
      ),
    ).toEqual(["<pending><active>", "Not set<2026-01-02>"]);
  });

  it("transaction that adds a field, renames another and updates a task shows the fields before the task", async () => {
    const { commit, dataSource } = await setup();
    const transaction = await commit(
      [{ $ref: mockTask1Uid, status: "active" }],
      [
        { type: "Field", key: "budget", name: "Budget", dataType: "integer" },
        { $ref: "status", name: "State" },
      ],
    );
    const shown = await show(transaction, dataSource);
    expect(shown.map(({ heading }) => heading)).toEqual([
      ["New Field", "Budget"],
      ["Change configuration", "StatusState"],
      ["Change Task", "Implement user authentication"],
    ]);
  });

  it("transaction is not shown when the workspace cannot be read, and the reason is shown instead", async () => {
    const { commit, dataSource } = await setup();
    const transaction = await commit([newTask]);
    render(
      <TransactionDisplay
        transaction={transaction}
        dataSource={{
          ...dataSource,
          search: async () => fail("offline", "The server does not respond"),
        }}
      />,
    );
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("The server does not respond");
  });

  it("change that Binder cannot read shows an error instead of breaking the page", async () => {
    const { commit, dataSource } = await setup();
    const transaction = await commit([newTask]);
    render(
      <TransactionDisplay
        transaction={{
          ...transaction,
          records: {
            [newTask.uid]: { uid: newTask.uid, tags: ["seq", [["move", "a"]]] },
          } as unknown as Transaction["records"],
        }}
        dataSource={dataSource}
      />,
    );
    expect((await screen.findByRole("alert")).textContent).not.toBe("");
  });
});
