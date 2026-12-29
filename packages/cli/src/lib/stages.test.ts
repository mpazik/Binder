import { join } from "node:path";
import { beforeEach, describe, expect, it } from "bun:test";
import { isErr, ok, omit, throwIfError } from "@binder/utils";
import "@binder/utils/tests";
import type { EntityRef, Fieldset, KnowledgeGraph } from "@binder/repo";
import {
  mockProjectUid,
  mockTask1Record,
  mockTask1Uid,
  mockTask2Uid,
  mockTransactionInitInput,
} from "@binder/repo/mocks";
import { mockConfig, createMockRuntimeContextWithDb } from "../runtime.mock.ts";
import type { RuntimeContextWithDb } from "../runtime.ts";
import { createStages, type StageEdit, type Stages } from "./stages.ts";

const holidayUid = "_holiday001";
const tripUid = "_tripPrj001";
const createHoliday = {
  type: "Task",
  uid: holidayUid,
  key: "holiday",
  title: "Plan holiday",
};
const createTrip = {
  type: "Project",
  uid: tripUid,
  key: "trip",
  title: "Trip",
};
const stagedHoliday = {
  ...createHoliday,
  status: "pending",
  priority: "medium",
};

const edit = (...records: object[]): StageEdit =>
  ({ records }) as unknown as StageEdit;

const fetchState = async (
  kg: KnowledgeGraph,
): Promise<Record<string, Fieldset>> => {
  const { items } = throwIfError(await kg.search({}));
  return Object.fromEntries(
    items.map((item) => [
      item.uid as string,
      Object.fromEntries(
        Object.entries(omit(item, ["id"])).filter(
          ([, value]) =>
            value !== null && !(Array.isArray(value) && value.length === 0),
        ),
      ) as Fieldset,
    ]),
  );
};

const openSeeded = async (): Promise<RuntimeContextWithDb> => {
  const ctx = await createMockRuntimeContextWithDb();
  throwIfError(await ctx.kg.update(mockTransactionInitInput));
  return ctx;
};

describe("stages", () => {
  let ctx: RuntimeContextWithDb;
  let stages: Stages;

  beforeEach(async () => {
    ctx = await openSeeded();
    stages = createStages(ctx);
  });

  const stageAll = async (edits: StageEdit[]) => {
    for (const staged of edits)
      throwIfError(await stages.edit("travel", [staged]));
  };

  const updateWorkspace = async (...records: object[]) =>
    throwIfError(await ctx.kg.update({ author: "other", ...edit(...records) }));

  const getVersion = async () => throwIfError(await ctx.kg.version()).id;

  describe("edit", () => {
    const check = async (edits: StageEdit[], expected: object[]) => {
      const before = await fetchState(ctx.kg);
      const versionBefore = await getVersion();
      await stageAll(edits);

      const draft = throwIfError(await stages.read("travel"));
      const stagedRecords: object[] = draft.records ?? [];
      expect(stagedRecords).toEqual(expected);
      expect(await fetchState(ctx.kg)).toEqual(before);

      const ordinary = await openSeeded();
      for (const input of edits)
        throwIfError(await ordinary.kg.update({ author: "test", ...input }));
      const applied = await stages.apply("travel");
      if (expected.length === 0) expect(applied).toBeErrWithKey("stage-empty");
      else expect(applied).toBeOk();
      expect(await fetchState(ctx.kg)).toEqual(await fetchState(ordinary.kg));
      expect((await getVersion()) - versionBefore).toBe(
        expected.length === 0 ? 0 : 1,
      );
    };

    it("update of a staged new record changes that record", () =>
      check(
        [edit(createHoliday), edit({ $ref: "holiday", status: "active" })],
        [{ ...stagedHoliday, status: "active" }],
      ));

    it("new record linked by key in a later edit keeps its uid", () =>
      check(
        [edit(createHoliday), edit({ ...createTrip, tasks: ["holiday"] })],
        [
          { ...stagedHoliday, project: tripUid },
          { ...createTrip, status: "active" },
        ],
      ));

    it("cleared default of a new record does not come back", () =>
      check(
        [edit(createHoliday), edit({ $ref: "holiday", priority: null })],
        [{ ...stagedHoliday, priority: null }],
      ));

    it("list operations of several edits are kept in order", () =>
      check(
        [
          edit({ $ref: mockTask1Uid, tags: [["insert", "last"]] }),
          edit({ $ref: mockTask1Uid, tags: [["insert", "first", 0]] }),
          edit({ $ref: mockTask1Uid, tags: [["remove", "urgent"]] }),
        ],
        [{ $ref: mockTask1Uid, tags: ["first", "important", "last"] }],
      ));

    it("whole list replaces earlier list operations", () =>
      check(
        [
          edit({ $ref: mockTask1Uid, tags: [["insert", "last"]] }),
          edit({ $ref: mockTask1Uid, tags: ["only"] }),
        ],
        [{ $ref: mockTask1Uid, tags: ["only"] }],
      ));

    it("text that looks like a number stays text in the file", () =>
      check(
        [edit({ $ref: mockTask1Uid, title: "007" })],
        [{ $ref: mockTask1Uid, title: "007" }],
      ));

    it("value set back to the workspace value leaves no change", () =>
      check(
        [
          edit({ $ref: mockTask1Uid, title: "Other" }),
          edit({ $ref: mockTask1Uid, title: mockTask1Record.title }),
        ],
        [],
      ));

    it("delete of a staged new record leaves no change", () =>
      check(
        [
          edit({ ...createHoliday, tags: ["trip"] }),
          edit({ $ref: "holiday", $delete: true }),
        ],
        [],
      ));

    it("linked project that is changed and then deleted is stored only as a delete", () =>
      check(
        [
          edit({ $ref: mockProjectUid, title: "Other" }),
          edit({ $ref: mockProjectUid, $delete: true }),
        ],
        [{ $ref: mockProjectUid, $delete: true }],
      ));

    it("chain of many-to-many links states each link one time", () =>
      check(
        [
          edit({ $ref: mockTask1Uid, relatedTo: [mockTask2Uid] }),
          edit({ ...createHoliday, relatedTo: [mockTask1Uid] }),
          edit({
            ...createHoliday,
            uid: "_packing001",
            key: "packing",
            relatedTo: ["holiday"],
          }),
        ],
        [
          { $ref: mockTask1Uid, relatedTo: [mockTask2Uid, holidayUid] },
          stagedHoliday,
          {
            ...stagedHoliday,
            uid: "_packing001",
            key: "packing",
            relatedTo: [holidayUid],
          },
        ],
      ));

    it("record can use a field that the same stage defines", async () => {
      await stageAll([
        {
          configs: [{ type: "Field", key: "budget", dataType: "integer" }],
        } as unknown as StageEdit,
        edit({ ...createHoliday, budget: 5 }),
      ]);

      throwIfError(await stages.apply("travel"));
      expect((await fetchState(ctx.kg))[holidayUid]).toEqual({
        ...stagedHoliday,
        budget: 5,
      });
    });

    it("author and message stay until an edit gives new ones, and tags of all edits are kept", async () => {
      await stageAll([
        {
          ...edit(createHoliday),
          author: "planner",
          message: "Plan",
          tags: ["a"],
        },
        { ...edit({ $ref: "holiday", status: "active" }), tags: ["b"] },
      ]);
      expect(throwIfError(await stages.read("travel"))).toMatchObject({
        author: "planner",
        message: "Plan",
        tags: ["a", "b"],
      });

      await stageAll([{ message: "Final", author: "reviewer" }]);
      expect(throwIfError(await stages.read("travel"))).toMatchObject({
        author: "reviewer",
        message: "Final",
        tags: ["a", "b"],
      });
    });

    const checkRefused = async (invalid: StageEdit, errorKey: string) => {
      await stageAll([edit(createHoliday)]);
      const path = join(mockConfig.paths.data, "staging", "travel.yaml");
      const before = throwIfError(await ctx.fs.readFile(path));

      expect(await stages.edit("travel", [invalid])).toBeErrWithKey(errorKey);
      expect(throwIfError(await ctx.fs.readFile(path))).toBe(before);
    };

    it("unknown option value is refused and leaves the stage unchanged", () =>
      checkRefused(
        edit({ $ref: "holiday", status: "missing" }),
        "changeset-input-process-failed",
      ));

    it("three new links that form a triangle are refused and leave the stage unchanged", () =>
      checkRefused(
        edit(
          { ...createHoliday, uid: "_packing001", key: "a", relatedTo: [] },
          { $ref: mockTask1Uid, relatedTo: [mockTask2Uid, "holiday"] },
          { $ref: mockTask2Uid, relatedTo: [mockTask1Uid, "holiday"] },
        ),
        "stage-edit-unsupported",
      ));

    it("refuses a name that leaves the staging directory", async () => {
      expect(
        await stages.edit("../travel", [edit(createHoliday)]),
      ).toBeErrWithKey("invalid-stage-name");
    });
  });

  it("staged new record is found in a preview and is not found in the workspace", async () => {
    await stageAll([edit(createHoliday)]);

    const staged = await stages.preview("travel", () =>
      ctx.kg.fetchEntity("holiday" as never),
    );
    expect(throwIfError(staged)).toMatchObject(stagedHoliday);
    expect(await ctx.kg.fetchEntity("holiday" as never)).toBeErrWithKey(
      "entity-not-found",
    );
  });

  describe("workspace changes after staging", () => {
    const staged = edit({
      $ref: mockTask1Uid,
      title: "Staged",
      status: "active",
    });

    const checkConflict = async (fields: string[]) => {
      const version = await getVersion();
      const result = await stages.apply("travel");
      expect(result).toBeErrWithKey("stage-conflict");
      if (!isErr(result)) return;
      const { errors } = result.error.data as { errors: { field: string }[] };
      expect(errors.map(({ field }) => field)).toEqual(fields);
      expect(await getVersion()).toBe(version);
      expect(await stages.read("travel")).toBeOk();
    };

    const checkApplied = async (uid: string, expected: object) => {
      expect(await stages.apply("travel")).toBeOk();
      expect((await fetchState(ctx.kg))[uid]).toMatchObject(expected);
      expect(throwIfError(await stages.list())).toEqual([]);
    };

    it("change of another field does not block apply", async () => {
      await stageAll([staged]);
      await updateWorkspace({ $ref: mockTask1Uid, priority: "high" });

      await checkApplied(mockTask1Uid, {
        title: "Staged",
        status: "active",
        priority: "high",
      });
    });

    it("staged title that someone else already set does not block apply", async () => {
      await stageAll([staged]);
      await updateWorkspace({ $ref: mockTask1Uid, title: "Staged" });

      await checkApplied(mockTask1Uid, { title: "Staged", status: "active" });
    });

    it("change that was undone does not block apply", async () => {
      await stageAll([staged]);
      await updateWorkspace({ $ref: mockTask1Uid, title: "Theirs" });
      throwIfError(await ctx.kg.rollback(1));

      await checkApplied(mockTask1Uid, { title: "Staged" });
    });

    it("change of a staged field is refused and names the field", async () => {
      await stageAll([staged]);
      await updateWorkspace({ $ref: mockTask1Uid, title: "Theirs" });

      expect(await stages.validate("travel")).toBeErrWithKey("stage-conflict");
      await checkConflict(["title"]);
    });

    it("edit of another field does not hide the conflict", async () => {
      await stageAll([staged]);
      await updateWorkspace({ $ref: mockTask1Uid, title: "Theirs" });
      await stageAll([edit({ $ref: mockTask1Uid, priority: "low" })]);

      await checkConflict(["title"]);
    });

    it("staging the same value again settles the conflict", async () => {
      await stageAll([staged]);
      await updateWorkspace({ $ref: mockTask1Uid, title: "Theirs" });
      await stageAll([edit({ $ref: mockTask1Uid, title: "Staged" })]);

      await checkApplied(mockTask1Uid, { title: "Staged" });
    });

    it("conflict settled with the workspace value drops the staged title", async () => {
      await stageAll([staged]);
      await updateWorkspace({ $ref: mockTask1Uid, title: "Theirs" });
      await stageAll([edit({ $ref: mockTask1Uid, title: "Theirs" })]);

      await checkApplied(mockTask1Uid, { title: "Theirs", status: "active" });
    });

    it("conflict on a list is still refused after another list operation is staged", async () => {
      await stageAll([
        edit({ $ref: mockTask1Uid, tags: [["insert", "mine"]] }),
      ]);
      await updateWorkspace({
        $ref: mockTask1Uid,
        tags: [["insert", "theirs"]],
      });
      await stageAll([
        edit({ $ref: mockTask1Uid, tags: [["insert", "more"]] }),
      ]);

      await checkConflict(["tags"]);
    });

    it("staged delete of a record that changed later is refused, and is applied after the delete is staged again", async () => {
      const deletion = edit({ $ref: mockTask2Uid, $delete: true });
      await stageAll([deletion]);
      await updateWorkspace({ $ref: mockTask2Uid, title: "Theirs" });
      await checkConflict(["title"]);

      await stageAll([deletion]);
      expect(await stages.apply("travel")).toBeOk();
      expect((await fetchState(ctx.kg))[mockTask2Uid]).toBeUndefined();
    });

    it("deleted target is refused without a commit", async () => {
      await stageAll([staged]);
      await updateWorkspace({ $ref: mockTask1Uid, $delete: true });
      const version = await getVersion();

      expect(await stages.apply("travel")).toBeErr();
      expect(await getVersion()).toBe(version);
      expect(await stages.read("travel")).toBeOk();
    });
  });

  describe("unstage", () => {
    const checkUnstaged = async (
      edits: StageEdit[],
      ref: string,
      expected: object[],
    ) => {
      await stageAll(edits);
      throwIfError(
        await stages.edit("travel", [], { unstage: [ref as EntityRef] }),
      );
      const { records = [] } = throwIfError(await stages.read("travel"));
      expect(records as object[]).toEqual(expected);
    };
    const stagedTitle = { $ref: mockTask1Uid, title: "Staged" };

    it("delete of a linked project is removed together with its removed links", () =>
      checkUnstaged(
        [edit(stagedTitle), edit({ $ref: mockProjectUid, $delete: true })],
        mockProjectUid,
        [stagedTitle],
      ));

    it("change found by the key of its record is removed", () =>
      checkUnstaged(
        [edit(stagedTitle), edit(createHoliday)],
        mockTask1Record.key,
        [stagedHoliday],
      ));

    it("unstaging a new project clears the link that a staged task has to it", () =>
      checkUnstaged(
        [edit(createTrip), edit({ ...createHoliday, project: tripUid })],
        "trip",
        [stagedHoliday],
      ));

    it("unstaging a new record that someone else created meanwhile does not stage its delete", async () => {
      await stageAll([edit(createHoliday)]);
      await updateWorkspace(createHoliday);
      await checkUnstaged([], holidayUid, []);
    });

    it("stage can be applied after the change of a deleted record is removed", async () => {
      await stageAll([edit(stagedTitle, createHoliday)]);
      await updateWorkspace({ $ref: mockTask1Uid, $delete: true });
      await checkUnstaged([], mockTask1Uid, [stagedHoliday]);

      expect(await stages.apply("travel")).toBeOk();
      expect((await fetchState(ctx.kg))[holidayUid]).toEqual(stagedHoliday);
    });

    const budgetField = {
      type: "Field",
      uid: "_budgetFld1",
      key: "budget",
      name: "Budget",
      dataType: "integer",
    };

    it("new field that a staged record uses is refused alone and removed together with the record", async () => {
      await stageAll([
        {
          configs: [budgetField],
          records: [{ ...createHoliday, budget: 3 }],
        } as unknown as StageEdit,
      ]);
      const unstage = (...refs: string[]) =>
        stages.edit("travel", [], { unstage: refs as EntityRef[] });

      expect(await unstage("budget")).toBeErrWithKey("stage-edit-unsupported");
      const { stage } = throwIfError(await unstage("budget", "holiday"));
      expect([stage.configs, stage.records]).toEqual([undefined, undefined]);
    });

    it("key of both a staged record and a staged field is refused, and each is removed by its uid", async () => {
      await stageAll([
        {
          configs: [budgetField],
          records: [{ ...createHoliday, key: "budget" }],
        } as unknown as StageEdit,
      ]);
      const unstage = (ref: string) =>
        stages.edit("travel", [], { unstage: [ref as EntityRef] });

      expect(await unstage("budget")).toBeErrWithKey("stage-change-ambiguous");
      const { stage } = throwIfError(await unstage(budgetField.uid));
      expect([stage.configs, stage.records as object[]]).toEqual([
        undefined,
        [{ ...stagedHoliday, key: "budget" }],
      ]);
    });

    it("unstaging a record without staged changes is refused, and the edit sent with it is not staged", async () => {
      await stageAll([edit(stagedTitle)]);
      const before = await stages.read("travel");
      expect(
        await stages.edit("travel", [edit(createHoliday)], {
          unstage: [mockTask2Uid],
        }),
      ).toBeErrWithKey("stage-change-not-found");
      expect(await stages.read("travel")).toEqual(before);
    });
  });

  it("empty message removes the stored message", async () => {
    await stageAll([
      { ...edit(createHoliday), message: "Trip plan" },
      { message: "" },
    ]);
    const { message } = throwIfError(await stages.read("travel"));
    expect(message).toBeUndefined();
  });

  it("stage that changed after its review is refused, and is applied with its new hash", async () => {
    await stageAll([edit(createHoliday)]);
    const reviewed = throwIfError(await stages.read("travel"));
    const { stage } = throwIfError(
      await stages.edit("travel", [edit({ $ref: "holiday", title: "New" })]),
    );
    const version = await getVersion();

    expect(
      await stages.apply("travel", { hash: reviewed.hash }),
    ).toBeErrWithKey("stage-changed");
    expect(await getVersion()).toBe(version);
    expect(await stages.read("travel")).toEqual(ok(stage));

    expect(await stages.apply("travel", { hash: stage.hash })).toBeOk();
    expect((await fetchState(ctx.kg))[holidayUid]!.title).toBe("New");
  });

  it("applies a hand-written transaction file without base values", async () => {
    const dir = join(mockConfig.paths.data, "staging");
    throwIfError(await ctx.fs.mkdir(dir, { recursive: true }));
    throwIfError(
      await ctx.fs.writeFile(
        join(dir, "manual.yaml"),
        "message: By hand\nrecords:\n  - key: task-implement-user-auth\n    tags: [[insert, manual]]\n",
      ),
    );

    expect(
      throwIfError(await stages.apply("manual")).transaction,
    ).toMatchObject({ author: mockConfig.author, message: "By hand" });
    expect((await fetchState(ctx.kg))[mockTask1Uid]!.tags).toEqual([
      "urgent",
      "important",
      "manual",
    ]);
  });

  it("stages are listed by name, and a discarded stage is not found", async () => {
    await stageAll([{ ...edit(createHoliday), message: "Trip plan" }]);
    throwIfError(await stages.edit("garden", [edit(createTrip)]));
    expect(throwIfError(await stages.list())).toEqual([
      {
        name: "garden",
        hash: throwIfError(await stages.read("garden")).hash,
        author: "test-user",
        records: 1,
        configs: 0,
      },
      {
        name: "travel",
        hash: throwIfError(await stages.read("travel")).hash,
        author: "test-user",
        message: "Trip plan",
        records: 1,
        configs: 0,
      },
    ]);

    throwIfError(await stages.discard("garden"));
    expect(await stages.read("garden")).toBeErrWithKey("stage-not-found");
    expect(await stages.discard("garden")).toBeErrWithKey("stage-not-found");
  });
});
