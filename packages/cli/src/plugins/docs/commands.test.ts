import { dirname, join, relative } from "path";
import { beforeEach, describe, expect, it } from "bun:test";
import { throwIfError } from "@binder/utils";
import "@binder/utils/tests";
import {
  mockTask1Key,
  mockTask1Uid,
  mockTask2Uid,
  mockTransactionInitInput,
} from "@binder/repo/mocks";
import { createMockRuntimeContextWithDb } from "../../runtime.mock";
import type { RuntimeContextWithDb } from "../../runtime";
import { mockDocumentTransactionInput } from "../../document/document.mock";
import { mockNavigationConfigInput } from "../../document/navigation.mock";
import { renderDocs } from "../../document/repository";
import { parseYamlEntity } from "../../document/yaml";
import { modifiedSnapshots } from "../../lib/snapshot";
import { updateWithWarnings } from "../../lib/update-with-warnings";
import { docsLintHandler, docsSyncHandler } from "./commands";

describe("docs", () => {
  describe("docsLintHandler", () => {
    let ctx: RuntimeContextWithDb;

    beforeEach(async () => {
      ctx = await createMockRuntimeContextWithDb();
      throwIfError(await ctx.kg.update(mockTransactionInitInput));
      throwIfError(await ctx.kg.update(mockDocumentTransactionInput));
      throwIfError(
        await ctx.kg.update({
          author: "test",
          configs: mockNavigationConfigInput,
        }),
      );
    });

    const check = async (
      configOverrides: Partial<RuntimeContextWithDb["config"]>,
      expected: "ok" | "err",
    ) => {
      const filePath = join(ctx.config.paths.docs, "all-tasks.yaml");
      throwIfError(await ctx.fs.mkdir(dirname(filePath), { recursive: true }));
      throwIfError(await ctx.fs.writeFile(filePath, "items: [unclosed"));

      const config = { ...ctx.config, ...configOverrides };
      const result = await docsLintHandler({ ...ctx, config, args: {} });

      if (expected === "ok") expect(result).toBeOk();
      else expect(result).toBeErr();
    };

    it("skips files matching exclude pattern", async () => {
      await check({ exclude: ["all-tasks.yaml"] }, "ok");
    });

    it("reports errors for files not matching exclude pattern", async () => {
      await check({}, "err");
    });

    it("only lints files matching include pattern", async () => {
      await check({ include: ["other/**"] }, "ok");
    });
  });

  describe("docsSyncHandler", () => {
    let ctx: RuntimeContextWithDb;

    beforeEach(async () => {
      ctx = await createMockRuntimeContextWithDb();
      throwIfError(await ctx.kg.update(mockTransactionInitInput));
      throwIfError(
        await ctx.kg.update({
          author: "test",
          configs: mockNavigationConfigInput,
        }),
      );
      throwIfError(await renderDocs(ctx));
    });

    const check = async (path: string) => {
      const absolutePath = join(ctx.config.paths.docs, "all-tasks.yaml");
      const content = throwIfError(await ctx.fs.readFile(absolutePath));
      throwIfError(
        await ctx.fs.writeFile(
          absolutePath,
          content.replace(
            "Implement user authentication",
            "Updated task title",
          ),
        ),
      );

      const result = await docsSyncHandler({ ...ctx, args: { path } });
      expect(result).toBeOk();

      const entity = throwIfError(
        await ctx.kg.fetchEntity(mockTask1Uid, undefined, "record"),
      );
      expect(entity.title).toBe("Updated task title");
    };

    it("detects changes when path is absolute", async () => {
      await check(join(ctx.config.paths.docs, "all-tasks.yaml"));
    });

    it("detects changes when path is root-relative", async () => {
      const docsDir = relative(ctx.config.paths.root, ctx.config.paths.docs);
      await check(`${docsDir}/all-tasks.yaml`);
    });

    it("detects changes when path is docs-relative", async () => {
      await check("all-tasks.yaml");
    });

    describe("formatting across edits", () => {
      const yaml = `tasks/${mockTask1Key}.yaml`;
      const markdown = `md-tasks/${mockTask1Key}.md`;
      const read = async (path: string) =>
        throwIfError(await ctx.fs.readFile(join(ctx.config.paths.docs, path)));

      const write = async (path: string, text: string) =>
        throwIfError(
          await ctx.fs.writeFile(join(ctx.config.paths.docs, path), text),
        );

      const sync = async (path: string, text: string) => {
        await write(path, text);
        throwIfError(await docsSyncHandler({ ...ctx, args: { path } }));
      };

      const change = async (fields: {
        title?: string;
        status?: string;
        description?: string;
      }) =>
        throwIfError(
          await updateWithWarnings(ctx.kg, {
            author: "test",
            records: [{ $ref: mockTask1Uid, ...fields }],
          }),
        );

      const quotedTitle = (title: string, status = "pending") =>
        `title: "${title}" # destination
status: ${status}
`;

      const statusInMarkdown = (title: string, status: string) =>
        `---
status: '${status}' # plan
---

# ${title}

## Description

Body
`;

      beforeEach(async () => {
        expect(
          (await change({ title: "Trip", description: "Body" })).warnings,
        ).toEqual([]);
      });

      it("accepts a formatting-only Markdown edit without rewriting or reporting it again", async () => {
        const version = throwIfError(await ctx.kg.version());
        const text = statusInMarkdown("Trip", "pending");
        await sync(markdown, text);

        expect(throwIfError(await ctx.kg.version())).toEqual(version);
        expect(await read(markdown)).toBe(text);
        const files = throwIfError(
          await modifiedSnapshots(
            ctx.db,
            ctx.fs,
            ctx.config.paths,
            join(ctx.config.paths.docs, markdown),
          ),
        );
        expect(files).toEqual([]);

        const render = throwIfError(await renderDocs({ ...ctx, force: false }));
        expect(render.divergedPaths).toEqual([]);
        expect(render.modifiedPaths).not.toContain(markdown);
        expect(await read(markdown)).toBe(text);
      });

      it("does not undo a Binder edit on the next sync after a formatting-only save", async () => {
        await sync(markdown, statusInMarkdown("Trip", "pending"));
        const { warnings } = await change({ status: "active" });
        const text = await read(markdown);

        throwIfError(await docsSyncHandler({ ...ctx, args: {} }));
        const { status } = throwIfError(await ctx.kg.fetchEntity(mockTask1Uid));
        expect({ status, warnings, text }).toEqual({
          status: "active",
          warnings: [],
          text: statusInMarkdown("Trip", "active"),
        });
      });

      it("invalidates the previous render after resolving a divergence on disk", async () => {
        await write(yaml, quotedTitle("Local"));
        expect((await change({ title: "Tokyo" })).warnings).toHaveLength(1);
        await sync(yaml, quotedTitle("Tokyo"));

        await change({ title: "Trip" });
        const current = await read(yaml);
        await sync(yaml, current.replace("pending", "active"));

        const task = throwIfError(await ctx.kg.fetchEntity(mockTask1Uid));
        expect({ current, title: task.title, status: task.status }).toEqual({
          current: quotedTitle("Trip"),
          title: "Trip",
          status: "active",
        });
      });

      it("keeps a synced heading style and list comment on repeated renders", async () => {
        const list = "all-tasks.yaml";
        const heading = (await read(markdown)).replace("# Trip", "Trip\n====");
        const commented = "# My list\n" + (await read(list));
        await sync(markdown, heading);
        await sync(list, commented);

        for (let i = 0; i < 2; i++) {
          const render = throwIfError(
            await renderDocs({ ...ctx, force: false }),
          );
          expect(render.modifiedPaths).toEqual([]);
          expect(render.divergedPaths).toEqual([]);
          expect(await read(markdown)).toBe(heading);
          expect(await read(list)).toBe(commented);
        }

        await change({ status: "active" });
        expect(await read(markdown)).toBe(heading.replace("pending", "active"));
      });

      it("does not accept an edit made after sync read the formatting", async () => {
        await write(markdown, statusInMarkdown("Trip", "pending"));
        const later = statusInMarkdown("Unsynced title", "pending");
        const fs = { ...ctx.fs };
        fs.readFile = async (path) => {
          const result = await ctx.fs.readFile(path);
          if (path === join(ctx.config.paths.docs, markdown)) {
            await write(markdown, later);
            fs.readFile = ctx.fs.readFile;
          }
          return result;
        };

        throwIfError(
          await docsSyncHandler({ ...ctx, fs, args: { path: markdown } }),
        );
        const { warnings } = await change({ title: "Kyoto" });
        expect(warnings).toMatchObject([
          {
            subscriber: "docs",
            error: { key: "docs-diverged", data: { paths: [markdown] } },
          },
        ]);
        expect(await read(markdown)).toBe(later);
      });

      it("accepts formatting in one view and a value in another in the same sync", async () => {
        await write(markdown, statusInMarkdown("Trip", "pending"));
        await write(yaml, "title: Kyoto\nstatus: pending\n");
        throwIfError(await docsSyncHandler({ ...ctx, args: {} }));

        expect(throwIfError(await ctx.kg.fetchEntity(mockTask1Uid)).title).toBe(
          "Kyoto",
        );
        expect(await read(markdown)).toBe(statusInMarkdown("Kyoto", "pending"));
      });

      it("uses the latest formatting-only edit without creating a record change", async () => {
        const version = throwIfError(await ctx.kg.version());
        await sync(yaml, quotedTitle("Trip"));
        await sync(
          yaml,
          `title: 'Trip' # latest
status: pending
`,
        );
        expect(throwIfError(await ctx.kg.version())).toEqual(version);

        const { warnings } = await change({ title: "Kyoto" });
        expect({ warnings, text: await read(yaml) }).toEqual({
          warnings: [],
          text: `title: 'Kyoto' # latest
status: pending
`,
        });
      });

      it("preserves the file style through three edits of different lengths", async () => {
        await sync(yaml, quotedTitle("Japan"));
        await change({ title: "South Korea" });
        const first = await read(yaml);
        await change({ title: "UK" });
        const second = await read(yaml);
        await change({ title: "New Zealand" });
        expect([first, second, await read(yaml)]).toEqual([
          quotedTitle("South Korea"),
          quotedTitle("UK"),
          quotedTitle("New Zealand"),
        ]);
      });

      it("keeps a disk edit when Binder later changes a different field", async () => {
        await sync(yaml, quotedTitle("Kyoto"));
        const imported = await read(yaml);
        const { warnings } = await change({ status: "active" });
        const task = throwIfError(await ctx.kg.fetchEntity(mockTask1Uid));
        expect({ title: task.title, status: task.status }).toEqual({
          title: "Kyoto",
          status: "active",
        });
        expect({ warnings, imported, edited: await read(yaml) }).toEqual({
          warnings: [],
          imported: quotedTitle("Kyoto"),
          edited: quotedTitle("Kyoto", "active"),
        });
      });

      it("keeps each file's own comments and quoting when editing through another view", async () => {
        await sync(yaml, quotedTitle("Kyoto"));
        await sync(markdown, statusInMarkdown("Kyoto", "active"));
        await change({ title: "Tokyo" });
        expect({
          yaml: await read(yaml),
          markdown: await read(markdown),
        }).toEqual({
          yaml: quotedTitle("Tokyo", "active"),
          markdown: statusInMarkdown("Tokyo", "active"),
        });
      });

      it("rolls back the value without losing the file's local formatting", async () => {
        await sync(yaml, quotedTitle("Kyoto"));
        await change({ title: "Tokyo" });
        const edited = await read(yaml);
        throwIfError(await ctx.kg.rollback(1));
        expect([edited, await read(yaml)]).toEqual([
          quotedTitle("Tokyo"),
          quotedTitle("Kyoto"),
        ]);
      });

      it("renders the latest values without local formatting when the original file is unavailable", async () => {
        await sync(yaml, quotedTitle("Kyoto"));
        await change({ status: "active" });
        throwIfError(await ctx.fs.rm(join(ctx.config.paths.docs, yaml)));

        throwIfError(await renderDocs(ctx));
        expect(await read(yaml)).toBe(`title: Kyoto
status: active
`);
      });

      it("leaves the file alone when an unrelated record changes", async () => {
        await sync(yaml, quotedTitle("Trip"));
        throwIfError(
          await ctx.kg.update({
            author: "test",
            records: [{ $ref: mockTask2Uid, title: "Other task" }],
          }),
        );
        expect(await read(yaml)).toBe(quotedTitle("Trip"));
      });

      it("does not treat an unsynced value as formatting after a previous sync", async () => {
        await sync(yaml, quotedTitle("Trip"));
        await write(yaml, quotedTitle("Unsynced title"));
        const { warnings } = await change({ title: "New record title" });
        expect(warnings).toMatchObject([
          {
            subscriber: "docs",
            error: { key: "docs-diverged", data: { paths: [yaml] } },
          },
        ]);
        expect(await read(yaml)).toBe(quotedTitle("Unsynced title"));
      });

      it("quotes a string that would otherwise become a boolean without changing the next line", async () => {
        await sync(
          yaml,
          `title: Kyoto
status: 'pending' # unchanged
`,
        );
        await change({ title: "true" });
        const text = await read(yaml);
        expect(throwIfError(parseYamlEntity(text))).toEqual({
          title: "true",
          status: "pending",
        });
        expect(text).toEndWith("status: 'pending' # unchanged\n");
      });
    });
  });
});
