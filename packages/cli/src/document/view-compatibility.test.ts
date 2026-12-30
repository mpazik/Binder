import { beforeEach, describe, expect, it } from "bun:test";
import "@binder/utils/tests";
import { isErr, throwIfError } from "@binder/utils";
import {
  type EntityChangesetInput,
  type FieldsetNested,
  type RecordSchema,
} from "@binder/repo";
import {
  mockRecordSchema,
  mockStepsField,
  mockTask1Key,
  mockTask1Record,
  mockTask1Uid,
  mockTask2Key,
  mockTransactionInitInput,
} from "@binder/repo/mocks";
import type { MockFileSystem } from "../lib/filesystem.mock.ts";
import { docsLintHandler, docsSyncHandler } from "../plugins/docs/commands.ts";
import { createMockRuntimeContextWithDb, mockConfig } from "../runtime.mock.ts";
import type { RuntimeContextWithDb } from "../runtime.ts";
import { handleDocumentSave } from "../lsp/handlers/save-handler.ts";
import type { WorkspaceCtx, WorkspaceEntry } from "../lsp/workspace-manager.ts";
import { extract } from "./extraction.ts";
import { parseMarkdown } from "./markdown.ts";
import { renderDocs } from "./repository.ts";
import { mockDefaultViews } from "./view.mock.ts";
import {
  createViewEntity,
  type ViewEntity,
  type ViewKey,
} from "./view-entity.ts";
import {
  extractFieldsAst,
  parseView,
  renderView,
  renderViewAst,
} from "./view.ts";

const INCOMPATIBLE = "format-position-incompatible";

const richtextField = (richtextFormat: string, allowMultiple: boolean) => ({
  ...mockStepsField,
  richtextFormat,
  allowMultiple,
  ...(richtextFormat === "section" && { sectionDepth: 2 }),
});

const schema = {
  ...mockRecordSchema,
  fields: {
    ...mockRecordSchema.fields,
    word: richtextField("word", false),
    words: richtextField("word", true),
    phrase: richtextField("phrase", false),
    phrases: richtextField("phrase", true),
    line: richtextField("line", false),
    lines: richtextField("line", true),
    block: richtextField("block", false),
    blocks: richtextField("block", true),
    section: richtextField("section", false),
    sections: richtextField("section", true),
    part: richtextField("part", false),
    parts: richtextField("part", true),
    document: richtextField("document", false),
    documents: richtextField("document", true),
  },
} as unknown as RecordSchema;

const render = (
  template: string,
  data: FieldsetNested,
  views: ViewEntity[] = [],
) =>
  renderViewAst(
    schema,
    [...mockDefaultViews, ...views],
    parseView(template),
    data,
  );

describe("view compatibility", () => {
  describe("fields", () => {
    const templateBySlot = {
      phrase: "{field} after",
      line: "Label: {field}",
      block: "Before.\n\n{field}\n\nAfter.",
      section: "## Heading\n\n{field}\n\n## Next",
      part: "{field}\n\n---\n\nAfter.",
      afterLastRule: "# Title\n\n---\n\n{field}",
      document: "{field}",
    };

    const slotsForEmpty = (field: string): string =>
      Object.entries(templateBySlot)
        .filter(([, template]) => {
          const result = render(template.replace("field", field), {});
          if (!isErr(result)) return true;
          expect(result).toBeErrWithKey(INCOMPATIBLE);
          return false;
        })
        .map(([slot]) => slot)
        .join(" ");

    it("without a value fit only the slots that can hold their format", () => {
      expect({
        word: slotsForEmpty("word"),
        words: slotsForEmpty("words"),
        phrase: slotsForEmpty("phrase"),
        phrases: slotsForEmpty("phrases"),
        line: slotsForEmpty("line"),
        lines: slotsForEmpty("lines"),
        block: slotsForEmpty("block"),
        blocks: slotsForEmpty("blocks"),
        section: slotsForEmpty("section"),
        sections: slotsForEmpty("sections"),
        part: slotsForEmpty("part"),
        parts: slotsForEmpty("parts"),
        document: slotsForEmpty("document"),
        documents: slotsForEmpty("documents"),
      }).toEqual({
        word: "phrase line block section part afterLastRule document",
        words: "phrase line block section part afterLastRule document",
        phrase: "phrase line block section part afterLastRule document",
        phrases: "phrase line block section part afterLastRule document",
        line: "line block section part afterLastRule document",
        lines: "line block section part afterLastRule document",
        block: "block section part afterLastRule document",
        blocks: "section part afterLastRule document",
        section: "section part afterLastRule document",
        sections: "section part afterLastRule document",
        part: "part afterLastRule document",
        parts: "afterLastRule document",
        document: "afterLastRule document",
        documents: "",
      });
    });

    it("that allow several documents are rejected even with one stored document", () => {
      expect(render("{documents}", { documents: ["one"] })).toBeErrWithKey(
        INCOMPATIBLE,
      );
    });

    it("reject a document between two rules", () => {
      expect(
        render("Before.\n\n---\n\n{document}\n\n---\n\nAfter.", {
          document: "Body",
        }),
      ).toBeErrWithKey(INCOMPATIBLE);
    });

    it("reject a document after a rule when a paragraph follows it", () => {
      expect(
        render("Before.\n\n---\n\n{document}\n\nAfter.", {
          document: "Body",
        }),
      ).toBeErrWithKey(INCOMPATIBLE);
    });

    it("separate the parts of several records with rules when they fill the view", () => {
      expect(
        render("{tasks.part}\n", { tasks: [{ part: "A" }, { part: "B" }] }),
      ).toBeOkWith("A\n\n---\n\nB\n");
    });

    it("reject the parts of several records between two rules", () => {
      expect(
        render("# Title\n\n---\n\n{tasks.part}\n\n---\n\n{document}", {
          tasks: [{ part: "A" }, { part: "B" }],
          document: "Body",
        }),
      ).toBeErrWithKey(INCOMPATIBLE);
    });

    it("reject documents that a path collects from several records", () => {
      expect(
        render("{tasks.document}", {
          tasks: [{ document: "A" }, { document: "B" }],
        }),
      ).toBeErrWithKey(INCOMPATIBLE);
    });
  });

  describe("related views", () => {
    const taskPage = (viewFormat?: ViewEntity["viewFormat"]) =>
      createViewEntity("task-page", "# {title}\n\n---\n\n{document}", {
        viewFormat,
      });
    const ruledPart = createViewEntity(
      "ruled",
      "# {title}\n\n---\n\n{description}",
      { viewFormat: "part" },
    );

    const relatedRecords = {
      tasks: [
        { title: "A", status: "pending" },
        { title: "B", status: "pending" },
      ],
      project: { title: "P", tasks: [{ title: "A" }, { title: "B" }] },
    };

    const checkRejected = (
      template: string,
      views: ViewEntity[],
      data: FieldsetNested = relatedRecords,
    ) => {
      expect(render(template, data, views)).toBeErrWithKey(INCOMPATIBLE);
    };

    it("reject a repeated document view that has no records", () =>
      checkRejected(
        "{tasks|view:page}",
        [createViewEntity("page", "# {title}", { viewFormat: "document" })],
        { tasks: [] },
      ));

    it("reject a repeated view that ends with a document", () =>
      checkRejected("{tasks|view:task-page}", [taskPage("part")]));

    it("reject the same view when it declares no format", () =>
      checkRejected("{tasks|view:task-page}", [taskPage()]));

    it("reject a repeated view whose own template contains a rule", () =>
      checkRejected("{tasks|view:ruled}", [ruledPart]));

    it("reject a repeated view when its filter matches no records", () =>
      checkRejected("{tasks|where:status=active|view:task-page}", [
        taskPage("part"),
      ]));

    it("reject one view that ends with a document before a rule", () =>
      checkRejected("{project|view:task-page}\n\n---\n\nAfter.", [
        taskPage("part"),
      ]));

    it("reject a repeated view that contains a rule two levels below", () =>
      checkRejected("{tasks|view:wrapper}", [
        createViewEntity("wrapper", "{project|view:task-page}", {
          viewFormat: "part",
        }),
        taskPage("document"),
      ]));

    it("reject a repeated view that shows several parts", () =>
      checkRejected("{tasks|view:parts}", [
        createViewEntity("parts", "{parts}", { viewFormat: "part" }),
      ]));

    it("reject a repeated view that repeats a part view", () =>
      checkRejected("{tasks|view:list}", [
        createViewEntity("list", "{tasks|view:page}", { viewFormat: "part" }),
        createViewEntity("page", "# {title}", { viewFormat: "part" }),
      ]));

    it("reject a repeated view that collects parts from several records", () =>
      checkRejected("{tasks|view:collected}", [
        createViewEntity("collected", "{tasks.part}", { viewFormat: "part" }),
      ]));

    it("reject a nested view that cannot hold its own field", () =>
      checkRejected("{project|view:bad}", [
        createViewEntity("bad", "{documents}", { viewFormat: "document" }),
      ]));

    it("are checked quickly when many views link to each other", () => {
      const keys = Array.from({ length: 12 }, (_, index) => `linked-${index}`);
      const template = keys
        .map((key) => `## ${key}\n\n{tasks|view:${key}}`)
        .join("\n\n");
      const linked = keys.map((key) =>
        createViewEntity(key, template, { viewFormat: "section" }),
      );
      const startedAt = performance.now();
      expect(render(template, { tasks: [] }, linked)).toBeOk();
      expect(performance.now() - startedAt).toBeLessThan(1000);
    });

    it("accept a repeated part view in a document slot", () => {
      expect(
        render("{tasks|view:page}\n", relatedRecords, [
          createViewEntity("page", "# {title}", { viewFormat: "part" }),
        ]),
      ).toBeOkWith("# A\n\n---\n\n# B\n");
    });
  });

  describe("round trip", () => {
    const check = (
      template: string,
      data: FieldsetNested,
      markdown: string,
      views: ViewEntity[] = [],
    ) => {
      expect(render(template, data, views)).toBeOkWith(markdown);
      expect(
        extractFieldsAst(
          schema,
          [...mockDefaultViews, ...views],
          parseView(template),
          parseMarkdown(markdown),
          {},
        ),
      ).toBeOkWith(data);
    };

    it("keeps the rules of a document that fills the file", () =>
      check(
        "{document}\n",
        { document: "# One\n\n---\n\n# Two\n\n---\n\nEnd" },
        "# One\n\n---\n\n# Two\n\n---\n\nEnd\n",
      ));

    it("keeps a rule at the start of a document that fills the file", () =>
      check(
        "{document}\n",
        { document: "---\n\nOne\n\n---\n\nTwo" },
        "---\n\nOne\n\n---\n\nTwo\n",
      ));

    it("keeps the rules of a document after the last template rule", () =>
      check(
        "# {title}\n\n## Constraints\n\n{blocks}\n\n---\n\n{document}\n",
        {
          title: "Plan",
          blocks: ["One.", "Two."],
          document: "# Body\n\n---\n\nMore\n\n---\n\nEnd",
        },
        "# Plan\n\n## Constraints\n\nOne.\n\nTwo.\n\n---\n\n# Body\n\n---\n\nMore\n\n---\n\nEnd\n",
      ));

    it("keeps a document when the fields before it are empty", () =>
      check(
        "# {title}\n\n## Constraints\n\n{blocks}\n\n---\n\n{document}\n",
        { title: "Plan", blocks: [], document: "A\n\n---\n\nB" },
        "# Plan\n\n## Constraints\n\n\n\n---\n\nA\n\n---\n\nB\n",
      ));

    it("separates parts without splitting a fenced rule", () =>
      check(
        "{parts}\n",
        { parts: ["# A\n\n```\n---\n```", "# B"] },
        "# A\n\n```\n---\n```\n\n---\n\n# B\n",
      ));

    it("reads several parts after the last template rule as the same parts", () =>
      check(
        "# {title}\n\n---\n\n{parts}\n",
        { title: "Plan", parts: ["# A\n\nText", "B"] },
        "# Plan\n\n---\n\n# A\n\nText\n\n---\n\nB\n",
      ));

    it("keeps an empty list of parts after the last template rule", () =>
      check(
        "# {title}\n\n---\n\n{parts}\n",
        { title: "Plan", parts: [] },
        "# Plan\n\n---\n\n",
      ));

    it("reads related records with headings after the last template rule as separate records", () =>
      check(
        "# {title}\n\n---\n\n{tasks|view:page}\n",
        {
          title: "Plan",
          tasks: [
            { title: "A", description: "First" },
            { title: "B", description: "Second" },
          ],
        },
        "# Plan\n\n---\n\n# A\n\nFirst\n\n---\n\n# B\n\nSecond\n",
        [
          createViewEntity("page", "# {title}\n\n{description}", {
            viewFormat: "part",
          }),
        ],
      ));

    it("splits related part views without a heading at the rules", () =>
      check(
        "# {title}\n\n---\n\n{tasks|view:plain}\n",
        {
          title: "Plan",
          tasks: [
            { title: "A", description: "First" },
            { title: "B", description: "Second" },
          ],
        },
        "# Plan\n\n---\n\nA\n\nFirst\n\n---\n\nB\n\nSecond\n",
        [
          createViewEntity("plain", "{title}\n\n{description}", {
            viewFormat: "part",
          }),
        ],
      ));

    it("reads one part before a rule and one after it", () =>
      check(
        "{part}\n\n---\n\n{document}\n",
        { part: "# A\n\nText", document: "B\n\n---\n\nC" },
        "# A\n\nText\n\n---\n\nB\n\n---\n\nC\n",
      ));

    it("ends a list of related sections at the rule after it", () =>
      check(
        "## Tasks\n\n{tasks|view:task}\n\n---\n\n{document}\n",
        {
          tasks: [
            { title: "A", description: "First" },
            { title: "B", description: "Second" },
          ],
          document: "# Body\n\n---\n\nEnd",
        },
        "## Tasks\n\n### A\n\nFirst\n\n### B\n\nSecond\n\n---\n\n# Body\n\n---\n\nEnd\n",
        [
          createViewEntity("task", "### {title}\n\n{description}", {
            viewFormat: "section",
          }),
        ],
      ));

    it("keeps the rules of a document inside one related view", () =>
      check(
        "{status}\n\n---\n\n{project|view:page}\n",
        {
          status: "active",
          project: { title: "A", document: "One\n\n---\n\nTwo" },
        },
        "active\n\n---\n\n# A\n\n---\n\nOne\n\n---\n\nTwo\n",
        [
          createViewEntity("page", "# {title}\n\n---\n\n{document}", {
            viewFormat: "document",
          }),
        ],
      ));

    it("reads a frontmatter-like block at the start of a document that fills the file as text", () => {
      const markdown = "---\nowner: me\n---\n\nText\n";
      const views = [
        ...mockDefaultViews,
        createViewEntity("page", "{document}\n"),
      ];
      expect(
        extract(
          schema,
          { path: "page", view: "page" },
          markdown,
          "page.md",
          views,
          {},
        ),
      ).toBeOkWith(
        expect.objectContaining({ entity: { document: markdown.trim() } }),
      );
    });

    it("reads a rule of the view at the start of the file as a rule", () => {
      const views = [
        ...mockDefaultViews,
        createViewEntity("item", "- {title}", { viewFormat: "line" }),
        createViewEntity(
          "page",
          "{tasks|where:status=active|view:item}\n\n---\n\n{document}\n",
        ),
      ];
      const markdown = "---\n\nA\n\n---\n\nB\n";
      const document = "A\n\n---\n\nB";
      expect(
        renderView(schema, views, "page" as ViewKey, { tasks: [], document }),
      ).toBeOkWith(markdown);
      expect(
        extract(
          schema,
          { path: "page", view: "page" },
          markdown,
          "page.md",
          views,
          {},
        ),
      ).toBeOkWith(
        expect.objectContaining({ entity: { tasks: [], document } }),
      );
    });

    it("rejects text for several documents instead of keeping the first", () => {
      expect(
        extractFieldsAst(
          schema,
          mockDefaultViews,
          parseView("{documents}"),
          parseMarkdown("one\n\n---\n\ntwo"),
          {},
        ),
      ).toBeErrWithKey("array-required");
    });
  });

  describe("workspace", () => {
    let ctx: RuntimeContextWithDb;

    const taskFile = `${mockConfig.paths.docs}/tasks/${mockTask1Key}.md`;

    const bodiesField = {
      type: "Field",
      key: "bodies",
      dataType: "richtext",
      richtextFormat: "part",
      allowMultiple: true,
    };
    const incompatibleView = {
      type: "View",
      key: "broken-view",
      viewContent: "# {title}\n\n{bodies}\n",
    };

    const configs = (...inputs: Record<string, unknown>[]) => ({
      author: "test",
      configs: inputs as EntityChangesetInput<"config">[],
    });

    const readState = async () => ({
      version: throwIfError(await ctx.kg.version()),
      files: [...(ctx.fs as MockFileSystem).files]
        .filter(([path]) => path.startsWith(mockConfig.paths.docs))
        .map(([path, file]) => [path, file.content]),
    });

    beforeEach(async () => {
      ctx = await createMockRuntimeContextWithDb();
      throwIfError(await ctx.kg.update(mockTransactionInitInput));
      throwIfError(
        await ctx.kg.update(
          configs(
            bodiesField,
            {
              type: "View",
              key: "task-page",
              preamble: ["bodies"],
              viewContent: "# {title}\n\n{description}\n",
            },
            {
              type: "Navigation",
              key: "nav-task-pages",
              path: "tasks/{key}",
              where: { type: "Task" },
              view: "task-page",
            },
          ),
        ),
      );
      expect(await ctx.fs.exists(taskFile)).toBe(true);
    });

    describe("docs lint", () => {
      const lint = async () => {
        const printed: string[] = [];
        const ui = {
          ...ctx.ui,
          println: (...lines: string[]) => printed.push(...lines),
        };
        const result = await docsLintHandler({ ...ctx, ui, args: {} });
        return { result, printed };
      };

      it("accepts several documents that only the preamble shows", async () => {
        throwIfError(
          await ctx.kg.update(
            configs({ $ref: "bodies", richtextFormat: "document" }),
          ),
        );
        const { result, printed } = await lint();
        expect(result).toBeOk();
        expect(printed).toEqual([]);
      });

      it("reports a view outside the navigation that a new field format breaks", async () => {
        throwIfError(
          await ctx.kg.update(
            configs({
              type: "View",
              key: "bodies-view",
              viewContent: "{bodies}\n",
            }),
          ),
        );
        expect((await lint()).result).toBeOk();

        throwIfError(
          await ctx.kg.update(
            configs({ $ref: "bodies", richtextFormat: "document" }),
          ),
        );
        const { result, printed } = await lint();
        expect(result).toBeErrWithKey("validation-failed");
        expect(printed).toEqual([
          "\nViews:",
          expect.stringContaining("View 'bodies-view', slot '{bodies}'"),
        ]);
      });

      it("names a missing nested view whose replacement does not fit", async () => {
        throwIfError(
          await ctx.kg.update(
            configs({
              type: "View",
              key: "project-page",
              viewContent: "Intro\n\n{tasks|view:task-line}\n\nOutro\n",
            }),
          ),
        );
        const { result, printed } = await lint();
        expect(result).toBeErrWithKey("validation-failed");
        expect(printed).toEqual([
          "\nViews:",
          expect.stringContaining("View 'task-line' does not exist"),
        ]);
      });

      it("reports a broken view once when another view shows it", async () => {
        throwIfError(
          await ctx.kg.update(
            configs(incompatibleView, {
              type: "View",
              key: "outer-view",
              viewContent: "# {title}\n\n---\n\n{project|view:broken-view}\n",
            }),
          ),
        );
        const { printed } = await lint();
        expect(printed).toEqual([
          "\nViews:",
          expect.stringContaining("View 'broken-view', slot '{bodies}'"),
        ]);
      });
    });

    it("does not read a body that starts with a rule as frontmatter when the preamble has no values", async () => {
      const content = "---\n\ntitle: Example\n\n---\n\nBody";
      throwIfError(
        await ctx.kg.update({
          ...configs({ $ref: "task-page", viewContent: "{content}\n" }),
          records: [{ $ref: mockTask1Uid, content }],
        }),
      );
      const file = throwIfError(await ctx.fs.readFile(taskFile));
      expect(file).toBe(`---\n---\n\n${content}\n`);

      throwIfError(
        await ctx.fs.writeFile(taskFile, file.replace("Body", "Changed")),
      );
      throwIfError(await docsSyncHandler({ ...ctx, args: {} }));
      expect(await ctx.kg.fetchEntity(mockTask1Uid)).toBeOkWith(
        expect.objectContaining({
          title: mockTask1Record.title,
          content: content.replace("Body", "Changed"),
        }),
      );
    });

    it("renders a changed record when no navigation item uses the incompatible view", async () => {
      throwIfError(
        await ctx.kg.update({
          ...configs(incompatibleView),
          records: [{ $ref: mockTask1Uid, title: "Changed title" }],
        }),
      );
      expect(await renderDocs(ctx)).toBeOk();
      expect(throwIfError(await ctx.fs.readFile(taskFile))).toStartWith(
        "# Changed title\n",
      );
    });

    it("restoring the original text of a view file repairs the view", async () => {
      const viewFile = `${mockConfig.paths.binder}/views/task-page.md`;
      const original = throwIfError(await ctx.fs.readFile(viewFile));
      throwIfError(
        await ctx.fs.writeFile(viewFile, `${original}\n{bodies}\n\nEnd\n`),
      );
      throwIfError(await docsSyncHandler({ ...ctx, args: {} }));
      expect(await docsLintHandler({ ...ctx, args: {} })).toBeErr();

      throwIfError(await ctx.fs.writeFile(viewFile, original));
      throwIfError(await docsSyncHandler({ ...ctx, args: {} }));
      expect(await docsLintHandler({ ...ctx, args: {} })).toBeOk();
    });

    it("removes only the incompatible child and its descendants for each parent", async () => {
      const child = (path: string, parent = "nav-task-pages") => ({
        type: "Navigation",
        key: `nav-${path}`,
        path,
        parent,
      });
      throwIfError(
        await ctx.kg.update(
          configs(
            child("before"),
            { ...child("details"), view: "task-page" },
            child("data", "nav-details"),
            child("after"),
          ),
        ),
      );

      const taskDir = (key: string) => `${mockConfig.paths.docs}/tasks/${key}`;
      const tasks = [taskDir(mockTask1Key), taskDir(mockTask2Key)];
      for (const task of tasks) {
        expect(await ctx.fs.exists(`${task}/details.md`)).toBe(true);
        expect(await ctx.fs.exists(`${task}/details/data.yaml`)).toBe(true);
      }

      throwIfError(
        await ctx.kg.update(
          configs(incompatibleView, {
            $ref: "nav-details",
            view: "broken-view",
          }),
        ),
      );

      for (const task of tasks) {
        expect(await ctx.fs.exists(`${task}.md`)).toBe(true);
        expect(await ctx.fs.exists(`${task}/before.yaml`)).toBe(true);
        expect(await ctx.fs.exists(`${task}/after.yaml`)).toBe(true);
        expect(await ctx.fs.exists(`${task}/details.md`)).toBe(false);
        expect(await ctx.fs.exists(`${task}/details/data.yaml`)).toBe(false);
      }

      const original = throwIfError(await ctx.fs.readFile(taskFile));
      throwIfError(
        await ctx.fs.writeFile(
          taskFile,
          original.replace(mockTask1Record.title, "Changed title"),
        ),
      );
      const result = await renderDocs({ ...ctx, force: false });
      expect(result).toBeErrWithKey("render-partial");
      expect(isErr(result) && result.error.message).toContain("broken-view");
      expect(isErr(result) && result.error.data).toMatchObject({
        divergedPaths: [`tasks/${mockTask1Key}.md`],
      });

      throwIfError(await docsSyncHandler({ ...ctx, args: {} }));
      const task = taskDir(mockTask1Key);
      for (const suffix of [".md", "/before.yaml", "/after.yaml"]) {
        expect(throwIfError(await ctx.fs.readFile(task + suffix))).toContain(
          "Changed title",
        );
      }

      throwIfError(
        await ctx.kg.update(
          configs({ $ref: "nav-details", view: "task-page" }),
        ),
      );
      for (const suffix of ["/details.md", "/details/data.yaml"]) {
        expect(throwIfError(await ctx.fs.readFile(task + suffix))).toContain(
          "Changed title",
        );
      }
    });

    describe("with a stored incompatible view in the navigation", () => {
      const breakNavigation = async () =>
        throwIfError(
          await ctx.kg.update(
            configs(incompatibleView, {
              $ref: "nav-task-pages",
              view: "broken-view",
            }),
          ),
        );

      const editTaskFile = async () => {
        const content = throwIfError(await ctx.fs.readFile(taskFile));
        throwIfError(await ctx.fs.writeFile(taskFile, `${content}\nAdded\n`));
      };

      const listFile = `${mockConfig.paths.docs}/all-tasks.yaml`;
      const listNavigation = {
        type: "Navigation",
        key: "nav-all-tasks",
        path: "all-tasks",
        query: { filters: { type: "Task" } },
      };

      it("files of the view are removed, and return with current data after the repair", async () => {
        await breakNavigation();
        const result = await renderDocs(ctx);
        expect(result).toBeErrWithKey("render-partial");
        expect(isErr(result) && result.error.message).toContain("broken-view");
        expect(await ctx.fs.exists(taskFile)).toBe(false);

        throwIfError(
          await ctx.kg.update({
            ...configs({ $ref: "nav-task-pages", view: "task-page" }),
            records: [{ $ref: mockTask1Uid, title: "Changed title" }],
          }),
        );
        expect(throwIfError(await ctx.fs.readFile(taskFile))).toStartWith(
          "# Changed title\n",
        );
      });

      it("sync of another file keeps a record that was created after the view broke", async () => {
        await breakNavigation();
        throwIfError(await ctx.kg.update(configs(listNavigation)));
        throwIfError(
          await ctx.kg.update({
            author: "test",
            records: [{ type: "Task", key: "new-task", title: "New task" }],
          }),
        );
        const list = throwIfError(await ctx.fs.readFile(listFile));
        throwIfError(
          await ctx.fs.writeFile(
            listFile,
            list.replace(String(mockTask1Record.title), "Edited title"),
          ),
        );
        expect(await docsSyncHandler({ ...ctx, args: {} })).toBeOk();
        expect(await ctx.kg.fetchEntity(mockTask1Uid)).toBeOkWith(
          expect.objectContaining({ title: "Edited title" }),
        );
        expect(
          await ctx.kg.search({ filters: { key: "new-task" } }),
        ).toBeOkWith(
          expect.objectContaining({
            items: [expect.objectContaining({ title: "New task" })],
          }),
        );
      });

      it("synchronizes the view file that repairs the view", async () => {
        await breakNavigation();
        const viewFile = `${mockConfig.paths.binder}/views/broken-view.md`;
        throwIfError(
          await ctx.fs.writeFile(
            viewFile,
            "---\nkey: broken-view\n---\n\n# {title}\n",
          ),
        );
        expect(await docsSyncHandler({ ...ctx, args: {} })).toBeOk();
        expect(await renderDocs(ctx)).toBeOk();
      });

      it("file with unsynced edits stays, and a save in the editor is refused", async () => {
        await editTaskFile();
        await breakNavigation();
        expect(throwIfError(await ctx.fs.readFile(taskFile))).toEndWith(
          "Added\n",
        );
        const before = await readState();
        const message = await new Promise<string>((resolve) => {
          const connection = {
            sendNotification: (_: unknown, sent: { message: string }) =>
              resolve(sent.message),
          };
          void handleDocumentSave(
            { connection } as unknown as WorkspaceCtx,
            { document: { uri: `file://${taskFile}` } },
            { runtime: ctx } as WorkspaceEntry,
          );
        });
        expect(message).toContain("broken-view");
        expect(await readState()).toEqual(before);
      });

      it("sync of an edited record file is refused and changes no record", async () => {
        await editTaskFile();
        await breakNavigation();
        const before = await readState();
        expect(await docsSyncHandler({ ...ctx, args: {} })).toBeErrWithKey(
          INCOMPATIBLE,
        );
        expect(await readState()).toEqual(before);
      });
    });
  });
});
