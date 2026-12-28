import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeEach, describe, expect, it } from "bun:test";
import { throwIfError } from "@binder/utils";
import "@binder/utils/tests";
import type { ConfigKey } from "@binder/repo";
import {
  mockTask1Key,
  mockTask1Record,
  mockTask1Uid,
  mockTaskTypeKey,
  mockTransactionInitInput,
} from "@binder/repo/mocks";
import { TextDocument } from "vscode-languageserver-textdocument";
import { typeNavigationKey } from "../cli-config-schema.ts";
import { cliSnapshotMetadataTable } from "../db/schema.ts";
import {
  mockMdTaskViewEntity,
  mockNavigationConfigInput,
} from "../document/navigation.mock.ts";
import { createMockRuntimeContextWithDb } from "../runtime.mock.ts";
import type { RuntimeContextWithDb } from "../runtime.ts";
import { createDocumentCache, getDocumentContext } from "./document-context.ts";
import { createEntityContextCache } from "./entity-context.ts";
import type { EntityMappings } from "./entity-mapping.ts";

describe("getDocumentContext", () => {
  let runtime: RuntimeContextWithDb;

  beforeEach(async () => {
    runtime = await createMockRuntimeContextWithDb();
    throwIfError(await runtime.kg.update(mockTransactionInitInput));
    throwIfError(
      await runtime.kg.update({
        author: "test",
        configs: [
          ...mockNavigationConfigInput,
          {
            type: typeNavigationKey,
            key: "nav-titled-tasks" as ConfigKey,
            path: "titled/{title}",
            where: { type: mockTaskTypeKey },
            view: mockMdTaskViewEntity.key,
          },
        ],
      }),
    );
  });

  const checkMapping = async (
    relativePath: string,
    expected: EntityMappings,
  ) => {
    const path = join(runtime.config.paths.docs, relativePath);
    const file = await runtime.fs.readFile(path);
    const document = TextDocument.create(
      pathToFileURL(path).href,
      "markdown",
      1,
      file.data ?? "# Draft\n",
    );
    const context = throwIfError(
      await getDocumentContext(
        document,
        createDocumentCache(runtime.log),
        createEntityContextCache(runtime),
        runtime,
      ),
    );
    expect(context.entityMappings).toEqual(expected);
  };

  const matchedTask: EntityMappings = {
    kind: "document",
    mapping: { status: "matched", uid: mockTask1Uid, type: mockTaskTypeKey },
  };

  it("rendered file in a workspace with several records maps to its own record", () =>
    checkMapping(`md-tasks/${mockTask1Key}.md`, matchedTask));

  it("rendered file with spaces in its name maps to its record", () =>
    checkMapping(`titled/${mockTask1Record.title}.md`, matchedTask));

  it("file without snapshot metadata maps to the record named by its path", async () => {
    await runtime.db.delete(cliSnapshotMetadataTable);

    await checkMapping(`md-tasks/${mockTask1Key}.md`, matchedTask);
  });

  it("file that names no record maps to a new entity", () =>
    checkMapping("md-tasks/new-task.md", {
      kind: "document",
      mapping: { status: "new", type: undefined },
    }));
});
