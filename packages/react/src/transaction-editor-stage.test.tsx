import { type ComponentType, useState } from "react";
import { describe, expect, it } from "bun:test";
import {
  createError,
  type ErrorObject,
  fail,
  isEqual,
  isErr,
  ok,
  throwIfError,
} from "@binder/utils";
import {
  type ChangesetsInput,
  type KnowledgeGraph,
  openKnowledgeGraph,
} from "@binder/repo";
import type {
  EntityRef,
  FieldChangesetInput,
  Fieldset,
} from "@binder/repo/model";
import {
  getTestDatabase,
  mockTask1Uid,
  mockTask2Uid,
  mockTransactionInitInput,
} from "@binder/repo/mocks";
import { render, screen, setupDom, userEvent } from "./dom.mock.ts";
import {
  type DataSource,
  isEditorLoaded,
  type StageSource,
  TransactionChanges,
  TransactionEditor,
  type TransactionEditorProps,
  TransactionError,
  TransactionPlaceholder,
  type UnsavedChanges,
  useTransactionEditor,
} from "./index.ts";

type StoredStage = {
  version: number;
  message?: string;
  records: Fieldset[];
  configs?: Fieldset[];
  acceptedValuesByRef: Record<string, Fieldset>;
};

/** Keeps one stage in memory with the rules that `binder http` follows. */
const createMockStage = async (
  kg: KnowledgeGraph,
  initial: Pick<StoredStage, "records" | "configs" | "message">,
) => {
  const fetchStored = async (ref: unknown): Promise<Fieldset> => {
    const found = await kg.fetchEntity(ref as EntityRef);
    return isErr(found) ? {} : (found.data as Fieldset);
  };
  const readStoredValuesByRef = async (records: Fieldset[]) =>
    Object.fromEntries(
      await Promise.all(
        records.map(async ({ $ref, uid }) => [
          String($ref ?? uid),
          await fetchStored($ref ?? uid),
        ]),
      ),
    ) as Record<string, Fieldset>;

  let stored: StoredStage | null = {
    version: 1,
    ...initial,
    acceptedValuesByRef: await readStoredValuesByRef(initial.records),
  };
  const open = (hash?: string) => {
    if (!stored) return fail("stage-not-found", "Stage does not exist");
    return hash === undefined || hash === String(stored.version)
      ? ok(stored)
      : fail("stage-changed", "Stage changed");
  };
  const edit: StageSource["edit"] = async ({
    hash,
    message,
    records = [],
    unstage = [],
  }) => {
    const opened = open(hash);
    if (isErr(opened)) return opened;
    const next = new Map(
      opened.data.records.map((it) => [String(it.$ref ?? it.uid), it]),
    );
    for (const ref of unstage) next.delete(String(ref));
    const configs = opened.data.configs?.filter(
      ({ $ref, uid }) => !unstage.includes(($ref ?? uid) as EntityRef),
    );
    const acceptedValuesByRef = { ...opened.data.acceptedValuesByRef };
    for (const input of records as Fieldset[]) {
      const ref = String(input.$ref ?? input.uid);
      const current = await fetchStored(ref);
      const staged = next.get(ref);
      acceptedValuesByRef[ref] = { ...acceptedValuesByRef[ref], ...current };
      if (input.$delete && staged && !staged.$ref) next.delete(ref);
      else if (input.$delete) next.set(ref, { $ref: ref, $delete: true });
      else {
        const { $ref: _ref, ...values } = input;
        const merged = {
          ...(staged && !staged.$delete ? staged : { $ref: ref }),
          ...values,
        } as Fieldset;
        const changed = Object.entries(merged).filter(
          ([key, value]) =>
            key === "$ref" || !isEqual(value, current[key] ?? null),
        );
        if (changed.length > 1) next.set(ref, Object.fromEntries(changed));
        else next.delete(ref);
      }
    }
    stored = {
      ...opened.data,
      version: opened.data.version + 1,
      message: message ?? opened.data.message,
      records: [...next.values()],
      configs,
      acceptedValuesByRef,
    };
    return ok(undefined);
  };
  const validate: StageSource["validate"] = async () => {
    const opened = open();
    if (isErr(opened)) return opened;
    const { records, acceptedValuesByRef } = opened.data;
    const errors = await Promise.all(
      records.map(async (record, index) => {
        const ref = String(record.$ref ?? record.uid);
        const current = await fetchStored(ref);
        return Object.keys(record.$delete ? current : record)
          .filter((key) => key !== "$ref")
          .filter(
            (field) =>
              !isEqual(acceptedValuesByRef[ref]?.[field], current[field]),
          )
          .map((field) => ({
            namespace: "record",
            index,
            field,
            message: `${field} changed`,
          }));
      }),
    );
    return errors.flat().length > 0
      ? fail("stage-conflict", "The workspace changed", {
          data: { errors: errors.flat() },
        })
      : ok(undefined);
  };
  const source: StageSource = {
    getRecordSchema: async () => {
      for (const namespace of ["record", "config"] as const)
        for (const { $ref } of stored?.[`${namespace}s`] ?? [])
          if (
            $ref &&
            isErr(await kg.fetchEntity($ref as EntityRef, undefined, namespace))
          )
            return fail("stage-does-not-fit", "Stage does not fit");
      return kg.getRecordSchema();
    },
    read: async () => {
      const opened = open();
      if (isErr(opened)) return opened;
      const { version, message, records, configs } = opened.data;
      return ok({
        hash: String(version),
        author: "agent",
        message,
        records: records as FieldChangesetInput[],
        configs: configs as FieldChangesetInput[],
      });
    },
    validate,
    fetchConfig: async (ref) => {
      const found = await kg.fetchEntity(ref, undefined, "config");
      return isErr(found) ? found : ok(found.data as Fieldset);
    },
    edit,
    apply: async (hash) => {
      const opened = open(hash);
      if (isErr(opened)) return opened;
      const valid = await validate();
      if (isErr(valid)) return valid;
      const { records, configs, message } = opened.data;
      const result = await kg.update({
        author: "agent",
        message,
        records: records as ChangesetsInput<"record">,
        configs: configs as ChangesetsInput<"config">,
      });
      if (isErr(result)) return result;
      stored = null;
      return ok({ warnings: [] });
    },
    discard: async (hash) => {
      const opened = open(hash);
      if (isErr(opened)) return opened;
      stored = null;
      return ok(undefined);
    },
  };
  return {
    source,
    getRecords: () => stored?.records ?? null,
    getConfigs: () => stored?.configs ?? null,
    getMessage: () => stored?.message,
    editElsewhere: async (record: Fieldset) =>
      throwIfError(
        await edit({
          hash: String(stored!.version),
          records: [record as FieldChangesetInput],
        }),
      ),
    removeElsewhere: () => {
      stored = null;
    },
  };
};

const lostAnswer = () =>
  fail("transaction-unconfirmed", "The server does not respond");

const titleChange = { $ref: mockTask1Uid, title: "Staged title" };
const newTask = {
  uid: "_newTask001",
  key: "new-task",
  type: "Task",
  title: "New task",
  status: "pending",
  priority: "medium",
};
const renamedStatus = { $ref: "_fldStatus0", name: "State" };
const newField = {
  uid: "_budgetFld1",
  key: "budget",
  type: "Field",
  name: "Budget",
  dataType: "integer",
};
const storedTitle = "Implement user authentication";

const setup = async (
  initial: Pick<StoredStage, "records" | "configs" | "message">,
  override?: (source: StageSource) => Partial<StageSource>,
  Editor: ComponentType<TransactionEditorProps> = TransactionEditor,
) => {
  const kg = openKnowledgeGraph(getTestDatabase());
  throwIfError(await kg.update(mockTransactionInitInput));
  const startVersion = throwIfError(await kg.version()).id;
  const stage = await createMockStage(kg, initial);
  const dataSource: DataSource = {
    getRecordSchema: kg.getRecordSchema,
    fetchEntity: (ref) => kg.fetchEntity(ref),
    search: (query) => kg.search(query),
    getVersion: async () => fail("unused", "A stage has its own hash"),
    transact: async () => fail("unused", "A stage is never saved directly"),
  };
  const events: string[] = [];
  const unsaved: (UnsavedChanges | null)[] = [];
  render(
    <Editor
      dataSource={dataSource}
      stage={{ ...stage.source, ...override?.(stage.source) }}
      onStaged={() => events.push("staged")}
      onSaved={() => events.push("saved")}
      onDiscarded={() => events.push("discarded")}
      onUnsavedChange={(next) => unsaved.push(next)}
    />,
  );
  await screen.findAllByText(
    /^Staged by agent|^Draft of agent|^This (stage|draft) cannot be shown/,
  );
  const user = userEvent.setup();
  return {
    kg,
    stage,
    events,
    unsaved,
    user,
    updateWorkspace: async (record: Fieldset) =>
      throwIfError(
        await kg.update({
          author: "someone",
          records: [record] as unknown as ChangesetsInput<"record">,
        }),
      ),
    countTransactions: async () =>
      throwIfError(await kg.version()).id - startVersion,
    getTitle: async (uid: string) => {
      const found = await kg.fetchEntity(uid as EntityRef);
      return isErr(found) ? null : found.data.title;
    },
    typeTitle: async (text: string) => {
      const edit = screen.queryByRole("button", { name: /^Edit: / });
      if (edit) await user.click(edit);
      const title = screen.getByRole("textbox", { name: "Title" });
      await user.clear(title);
      await user.type(title, text);
    },
  };
};

const getButton = (name: string | RegExp) =>
  screen.getByRole("button", { name });
const isBlocked = (name: string | RegExp) =>
  getButton(name).getAttribute("aria-disabled") === "true";

const DraftReview = (props: TransactionEditorProps) => {
  const editor = useTransactionEditor({
    ...props,
    ...(props.stage && {
      stageWording: { name: "draft", resolveConflict: "Press Keep mine." },
    }),
  } as TransactionEditorProps);
  const [record, setRecord] = useState<number | null>(null);
  const [removal, setRemoval] = useState<(() => void) | null>(null);
  if (!isEditorLoaded(editor))
    return <TransactionPlaceholder editor={editor} />;
  return (
    <>
      <h1>Draft of {editor.stage?.author}</h1>
      <TransactionChanges
        editor={editor}
        editing={{
          record,
          onEdit: setRecord,
          onDone: () => {
            setRecord(null);
            void editor.save();
          },
        }}
        confirmRemoval={(change) => setRemoval(() => change)}
      />
      {removal && (
        <button
          onClick={() => {
            removal();
            setRemoval(null);
          }}
        >
          Confirm
        </button>
      )}
      <button onClick={() => void editor.stage?.discard()}>Discard</button>
      <TransactionError editor={editor} />
    </>
  );
};

describe("transaction editor of a stage", () => {
  setupDom();

  it("stage with a changed and a new record is applied as one transaction", async () => {
    const { user, events, countTransactions, getTitle } = await setup({
      records: [titleChange, newTask],
    });
    const heading = screen.getAllByRole("heading")[0]!.textContent;
    await user.click(getButton("Apply 2 changes"));
    await screen.findByText("Applied to the workspace");
    expect({
      heading,
      events,
      transactions: await countTransactions(),
      titles: [await getTitle(mockTask1Uid), await getTitle(newTask.uid)],
    }).toEqual({
      heading: `Change Task${storedTitle}Staged title`,
      events: ["saved"],
      transactions: 1,
      titles: ["Staged title", "New task"],
    });
  });

  it("unsaved edit blocks Apply, and saving it changes only the stage", async () => {
    const { user, stage, events, unsaved, typeTitle, countTransactions } =
      await setup({ records: [titleChange] });
    await typeTitle("Corrected");
    const isBlockedBefore = isBlocked("Apply 1 change");
    await user.click(getButton("Apply 1 change"));
    const recordsBefore = stage.getRecords();
    await user.click(getButton("Save to stage"));
    await screen.findByText("Saved to the stage.");
    expect({
      isBlockedBefore,
      recordsBefore,
      records: stage.getRecords(),
      isBlockedAfter: isBlocked("Apply 1 change"),
      events,
      lastUnsaved: unsaved.at(-1),
      transactions: await countTransactions(),
    }).toEqual({
      isBlockedBefore: true,
      recordsBefore: [titleChange],
      records: [{ ...titleChange, title: "Corrected" }],
      isBlockedAfter: false,
      events: ["staged"],
      lastUnsaved: null,
      transactions: 0,
    });
  });

  it("new record, change and delete can each be removed from the stage", async () => {
    const { user, stage } = await setup({
      records: [titleChange, newTask, { $ref: mockTask2Uid, $delete: true }],
    });
    for (const button of screen.getAllByRole("button", {
      name: /^Remove from stage: /,
    }))
      await user.click(button);
    await user.click(getButton("Save to stage"));
    await screen.findByText("This stage has no changes.");
    expect(stage.getRecords()).toEqual([]);
  });

  it("configuration change in a stage is listed without inputs and counted by Apply", async () => {
    await setup({ records: [titleChange], configs: [renamedStatus] });
    const configs = screen.getByRole("region", {
      name: "Configuration changes",
    });
    expect({
      text: configs.querySelector("dl")?.textContent,
      inputs: configs.querySelectorAll("input").length,
      apply: getButton(/^Apply/).textContent,
    }).toEqual({
      text: "nameStatusState",
      inputs: 0,
      apply: "Apply 2 changes (1 configuration)",
    });
  });

  it("removed configuration change stays in the stage until the next save, which keeps the other changes", async () => {
    const { user, stage, unsaved } = await setup({
      records: [titleChange],
      configs: [renamedStatus, newField],
    });
    await user.click(getButton(/^Remove from stage: .*State$/));
    const configsBefore = stage.getConfigs();
    const lastUnsaved = unsaved.at(-1);
    const focused = document.activeElement?.getAttribute("aria-label");
    const isBlockedBefore = isBlocked(/^Apply/);
    await user.click(getButton("Save to stage"));
    await screen.findByText("Saved to the stage.");
    expect({
      configsBefore,
      lastUnsaved,
      focused,
      isBlockedBefore,
      configs: stage.getConfigs(),
      records: stage.getRecords(),
      isBlockedAfter: isBlocked("Apply 2 changes (1 configuration)"),
    }).toEqual({
      configsBefore: [renamedStatus, newField],
      lastUnsaved: "edited",
      focused: "New Field: Budget",
      isBlockedBefore: true,
      configs: [newField],
      records: [titleChange],
      isBlockedAfter: false,
    });
  });

  describe("workspace changed after staging", () => {
    const setupConflict = async () => {
      const result = await setup({ records: [titleChange] });
      await result.updateWorkspace({ $ref: mockTask1Uid, title: "Theirs" });
      await result.user.click(getButton("Apply 1 change"));
      await screen.findByText(/^The workspace changed Title/);
      return result;
    };

    it("Apply is refused and shows the new workspace title", async () => {
      const { getTitle } = await setupConflict();
      expect({
        title: await getTitle(mockTask1Uid),
        heading: screen.getByRole("heading").textContent,
        isBlocked: isBlocked("Apply 1 change"),
      }).toEqual({
        title: "Theirs",
        heading: "Change TaskTheirsStaged title",
        isBlocked: true,
      });
    });

    it("staged title is applied after it is saved to the stage again", async () => {
      const { user, getTitle } = await setupConflict();
      await user.click(getButton("Save to stage"));
      await screen.findByText("Saved to the stage.");
      await user.click(getButton("Apply 1 change"));
      await screen.findByText("Applied to the workspace");
      expect(await getTitle(mockTask1Uid)).toBe("Staged title");
    });

    it("undone change leaves the stage and keeps the workspace title", async () => {
      const { user, stage, getTitle } = await setupConflict();
      await user.click(getButton("Undo change: Title"));
      await user.click(getButton("Save to stage"));
      await screen.findByText("This stage has no changes.");
      expect([stage.getRecords(), await getTitle(mockTask1Uid)]).toEqual([
        [],
        "Theirs",
      ]);
    });

    it("workspace change that arrived unseen before a save blocks Apply until it is reviewed", async () => {
      const { user, typeTitle, updateWorkspace } = await setup({
        records: [titleChange],
      });
      await typeTitle("Corrected");
      await updateWorkspace({ $ref: mockTask1Uid, title: "Theirs" });
      await user.click(getButton("Save to stage"));
      await screen.findByText(/^The workspace changed Title/);
      expect(isBlocked("Apply 1 change")).toBe(true);
    });
  });

  describe("stage changed by someone else", () => {
    it("stale edit does not replace the other edit and stays in the form", async () => {
      const { user, stage, typeTitle } = await setup({
        records: [titleChange],
      });
      await typeTitle("Mine");
      await stage.editElsewhere({ $ref: mockTask1Uid, title: "Other" });
      await user.click(getButton("Save to stage"));
      await screen.findByText(/^Someone changed this stage/);
      const typed = screen.getByRole<HTMLInputElement>("textbox", {
        name: "Title",
      }).value;
      await user.click(getButton("Drop my edits and load the new version"));
      await screen.findByText("Other");
      expect([typed, stage.getRecords()]).toEqual([
        "Mine",
        [{ $ref: mockTask1Uid, title: "Other" }],
      ]);
    });

    it("Apply and Discard of a version that someone has replaced are refused", async () => {
      const { user, stage, countTransactions } = await setup({
        records: [titleChange],
      });
      await stage.editElsewhere({ $ref: mockTask1Uid, title: "Second" });
      await user.click(getButton("Apply 1 change"));
      await screen.findByText(/^Nothing was applied, because someone/);
      const shownAfterApply = screen.queryByText("Second") !== null;
      await stage.editElsewhere({ $ref: mockTask1Uid, title: "Third" });
      await user.click(getButton("Discard stage…"));
      await user.click(getButton("Discard stage"));
      await screen.findByText(/^The stage was not discarded, because someone/);
      expect({
        shownAfterApply,
        shownAfterDiscard: screen.queryByText("Third") !== null,
        records: stage.getRecords(),
        transactions: await countTransactions(),
      }).toEqual({
        shownAfterApply: true,
        shownAfterDiscard: true,
        records: [{ $ref: mockTask1Uid, title: "Third" }],
        transactions: 0,
      });
    });

    it("late edit of a stage that someone already removed is refused", async () => {
      const { user, stage, typeTitle } = await setup({
        records: [titleChange],
      });
      await typeTitle("Late");
      stage.removeElsewhere();
      await user.click(getButton("Save to stage"));
      await screen.findByText(/^The stage no longer exists/);
      expect(stage.getRecords()).toBeNull();
    });
  });

  it("stage is discarded only after a second question, without a transaction", async () => {
    const { user, stage, events, countTransactions } = await setup({
      records: [titleChange],
    });
    await user.click(getButton("Discard stage…"));
    const recordsBefore = stage.getRecords();
    await user.click(getButton("Discard stage"));
    await screen.findByText(/^The stage was discarded/);
    expect({
      recordsBefore,
      records: stage.getRecords(),
      events,
      transactions: await countTransactions(),
    }).toEqual({
      recordsBefore: [titleChange],
      records: null,
      events: ["discarded"],
      transactions: 0,
    });
  });

  it("stage whose record was deleted cannot be shown but can be discarded", async () => {
    const { user, stage } = await setup({
      records: [{ $ref: "_missing001", title: "Lost" }],
    });
    await user.click(getButton("Discard stage…"));
    await user.click(getButton("Discard stage"));
    await screen.findByText(/^The stage was discarded/);
    expect(stage.getRecords()).toBeNull();
  });

  it("change of a deleted record is removed, and the rest of the stage opens", async () => {
    const { user, stage } = await setup({
      records: [{ $ref: "_missing001", title: "Lost" }, titleChange],
    });
    await user.click(getButton("Remove these changes from stage"));
    await screen.findByText("Staged title");
    expect([stage.getRecords(), isBlocked("Apply 1 change")]).toEqual([
      [titleChange],
      false,
    ]);
  });

  it("stage that changes a deleted field opens after that change is removed", async () => {
    const { user, stage } = await setup({
      records: [titleChange],
      configs: [{ $ref: "_missingFld", name: "Lost" }],
    });
    await user.click(getButton("Remove these changes from stage"));
    await screen.findByText("Staged title");
    expect([stage.getRecords(), stage.getConfigs()]).toEqual([
      [titleChange],
      [],
    ]);
  });

  it("cleared message is removed from the stage", async () => {
    const { user, stage } = await setup({
      records: [titleChange],
      message: "Plan",
    });
    await user.clear(screen.getByRole("textbox", { name: "Message" }));
    await user.click(getButton("Save to stage"));
    await screen.findByText("Saved to the stage.");
    expect(stage.getMessage()).toBe("");
  });

  describe("lost answer", () => {
    const loseFirstAnswer =
      (operation: "edit" | "apply", isCarriedOut: boolean) =>
      (source: StageSource): Partial<StageSource> => {
        let isFirst = true;
        const lose = async <T,>(run: () => Promise<T>) => {
          if (!isFirst) return run();
          isFirst = false;
          if (isCarriedOut) await run();
          return lostAnswer();
        };
        return operation === "edit"
          ? { edit: (edit) => lose(() => source.edit(edit)) }
          : { apply: (hash) => lose(() => source.apply(hash)) };
      };

    it("apply whose answer was lost is reported as unknown when the stage is gone", async () => {
      const { user, events, countTransactions } = await setup(
        { records: [titleChange] },
        loseFirstAnswer("apply", true),
      );
      await user.click(getButton("Apply 1 change"));
      await user.click(
        await screen.findByRole("button", { name: "Try again" }),
      );
      await screen.findByText(/^It is not known if this stage was applied/);
      expect({
        success: screen.queryByText("Applied to the workspace"),
        events,
        transactions: await countTransactions(),
      }).toEqual({ success: null, events: [], transactions: 1 });
    });

    it("apply that did not arrive is carried out once by the next try", async () => {
      const { user, countTransactions } = await setup(
        { records: [titleChange] },
        loseFirstAnswer("apply", false),
      );
      await user.click(getButton("Apply 1 change"));
      await user.click(
        await screen.findByRole("button", { name: "Try again" }),
      );
      await screen.findByText("Applied to the workspace");
      expect(await countTransactions()).toBe(1);
    });

    it("next try is refused when someone else changed the stage and it still has the removed configuration", async () => {
      const { user, stage } = await setup(
        { records: [titleChange], configs: [newField] },
        loseFirstAnswer("edit", false),
      );
      await user.click(getButton(/^Remove from stage: .*Budget$/));
      await user.click(getButton("Save to stage"));
      await screen.findByRole("button", { name: "Try again" });
      await stage.editElsewhere(titleChange);
      await user.click(getButton("Try again"));
      await screen.findByText(/it does not have all your edits/);
      expect(stage.getConfigs()).toEqual([newField]);
    });

    it("saved edit is found in the stage by the next try", async () => {
      const { user, stage, typeTitle } = await setup(
        { records: [titleChange] },
        loseFirstAnswer("edit", true),
      );
      await typeTitle("Corrected");
      await user.click(getButton("Save to stage"));
      await user.click(
        await screen.findByRole("button", { name: "Try again" }),
      );
      await screen.findByText("Saved to the stage.");
      expect(stage.getRecords()).toEqual([
        { ...titleChange, title: "Corrected" },
      ]);
    });
  });

  describe("host with its own layout", () => {
    const setupDraft = (records: Fieldset[], configs?: Fieldset[]) =>
      setup({ records, configs }, undefined, DraftReview);
    const getActions = () =>
      screen
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label"))
        .filter((label) => /^(Edit|Done|Show|Undo|Remove from)/.test(label!));

    it("open record is the only one with actions, and Done lets the host save it to the stage", async () => {
      const { user, stage, typeTitle, countTransactions } = await setupDraft(
        [titleChange, { $ref: mockTask2Uid, $delete: true }],
        [newField],
      );
      await typeTitle("Corrected");
      const actionsWhileOpen = getActions();
      const recordsBefore = stage.getRecords();
      await user.click(getButton("Done: Corrected"));
      await screen.findByRole("button", { name: "Edit: Corrected" });
      expect({
        actionsWhileOpen,
        recordsBefore,
        records: stage.getRecords(),
        transactions: await countTransactions(),
      }).toEqual({
        actionsWhileOpen: [
          "Done: Corrected",
          "Undo change: Title",
          "Remove from draft: Change Task: Corrected",
        ],
        recordsBefore: [titleChange, { $ref: mockTask2Uid, $delete: true }],
        records: [
          { ...titleChange, title: "Corrected" },
          { $ref: mockTask2Uid, $delete: true },
        ],
        transactions: 0,
      });
    });

    it("undo and removal of a configuration change happen only after the host confirms them", async () => {
      const { user } = await setupDraft([titleChange], [newField]);
      const isShown = (text: string) => screen.queryAllByText(text).length > 0;
      await user.click(getButton("Undo change: Title"));
      const isTitleKept = isShown("Staged title");
      await user.click(getButton("Confirm"));
      const isTitleUndone = !isShown("Staged title");
      await user.click(getButton("Remove from draft: New Field: Budget"));
      const isConfigKept = isShown("Budget");
      await user.click(getButton("Confirm"));
      expect({
        isTitleKept,
        isTitleUndone,
        isConfigKept,
        isConfigRemoved: !isShown("Budget"),
      }).toEqual({
        isTitleKept: true,
        isTitleUndone: true,
        isConfigKept: true,
        isConfigRemoved: true,
      });
    });

    it("field that the workspace also changed is reported as a conflict with the instruction of the host", async () => {
      const { user, typeTitle, updateWorkspace } = await setupDraft([
        titleChange,
      ]);
      await typeTitle("Corrected");
      await updateWorkspace({ $ref: mockTask1Uid, title: "Theirs" });
      await user.click(getButton("Done: Corrected"));
      const problem = await screen.findByText(/^The workspace changed/);
      expect(problem.textContent).toBe(
        "The workspace changed Title after this was staged. Press Keep mine.",
      );
    });

    it("draft that someone else changed is refused in the words of the host", async () => {
      const { user, stage, typeTitle } = await setupDraft([titleChange]);
      await typeTitle("Mine");
      await stage.editElsewhere({ $ref: mockTask1Uid, title: "Other" });
      await user.click(getButton("Done: Mine"));
      const error = await screen.findByRole("alert");
      expect(error.textContent).toBe(
        "Someone changed this draft. Your edits were not saved. Load the new version to continue.",
      );
    });

    it("discarded draft is reported in the words of the host", async () => {
      const { user } = await setupDraft([titleChange]);
      await user.click(getButton("Discard"));
      const status = await screen.findByRole("status");
      expect(status.textContent).toBe(
        "The draft was discarded. The workspace did not change.",
      );
    });

    it("draft of a deleted record that cannot be shown offers to discard the draft", async () => {
      await setupDraft([{ $ref: "_missing001", title: "Lost" }]);
      const labels = screen
        .getAllByRole("button")
        .map(({ textContent }) => textContent);
      expect(labels).toEqual([
        "Discard draft…",
        "Remove these changes from draft",
      ]);
    });
  });

  it("warning stays visible after the stage was applied", async () => {
    const warning: ErrorObject = createError(
      "file-failed",
      "Cannot write task.md.",
    );
    const { user } = await setup({ records: [titleChange] }, () => ({
      apply: async () => ok({ warnings: [warning] }),
    }));
    await user.click(getButton("Apply 1 change"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "Applied, but a step after it failed:Cannot write task.md.",
    );
  });
});
