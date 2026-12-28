import type { Argv } from "yargs";
import { z } from "zod";
import { fail, isErr, ok, type ResultAsync } from "@binder/utils";
import {
  type FieldsetNested,
  type EntityRef,
  type Includes,
  IncludesSchema,
  type NamespaceEditable,
  normalizeEntityRef,
  type ReadonlyKnowledgeGraph,
} from "@binder/repo";
import {
  type CommandHandlerReadonly,
  type CommandHandlerWithDb,
  type GlobalOptions,
  runtimeWithDb,
  runtimeWithReadonlyRepo,
} from "../runtime.ts";
import { types } from "../cli/types.ts";
import {
  fieldsOption,
  itemFormatOption,
  namespaceOption,
  stageOption,
} from "../cli/options.ts";
import type { SerializeItemFormat } from "../utils/serialize.ts";
import { isStdinPiped, readStdinAs } from "../cli/stdin.ts";
import { formatNamespaceReferences } from "../lib/reference.ts";
import { createStages } from "../lib/stages.ts";

const ReadStdinSchema = z.object({
  includes: IncludesSchema.optional(),
});

type ReadArgs = {
  ref: EntityRef;
  namespace: NamespaceEditable;
  format?: SerializeItemFormat;
  fields?: Includes;
};

const readIncludes = async (
  args: ReadArgs,
): ResultAsync<Includes | undefined> => {
  if (!isStdinPiped()) return ok(args.fields);
  if (args.fields !== undefined)
    return fail(
      "conflicting-input",
      "Cannot combine stdin with --fields option",
    );

  const stdinResult = await readStdinAs(ReadStdinSchema);
  return isErr(stdinResult) ? stdinResult : ok(stdinResult.data.includes);
};

const readEntity = async (
  kg: ReadonlyKnowledgeGraph,
  args: ReadArgs,
  includes: Includes | undefined,
): ResultAsync<FieldsetNested> => {
  const result = await kg.fetchEntity(args.ref, includes, args.namespace);
  if (isErr(result)) return result;
  return formatNamespaceReferences(kg, result.data, args.namespace);
};

const readHandler: CommandHandlerReadonly<ReadArgs> = async ({
  kg,
  ui,
  args,
}) => {
  const includes = await readIncludes(args);
  if (isErr(includes)) return includes;
  const entity = await readEntity(kg, args, includes.data);
  if (isErr(entity)) return entity;
  ui.printData(entity.data, args.format);
  return ok(undefined);
};

const readStagedHandler: CommandHandlerWithDb<
  ReadArgs & { stage: string }
> = async (ctx) => {
  const { kg, ui, args } = ctx;
  const includes = await readIncludes(args);
  if (isErr(includes)) return includes;
  const entity = await createStages(ctx).preview(args.stage, () =>
    readEntity(kg, args, includes.data),
  );
  if (isErr(entity)) return entity;
  ui.printData(entity.data, args.format);
  return ok(undefined);
};

const runRead = runtimeWithReadonlyRepo(readHandler);
// A stage is shown by applying it and rolling it back, which needs write access.
const runStagedRead = runtimeWithDb(readStagedHandler);

export const ReadCommand = types({
  command: "read <ref>",
  aliases: ["fetch", "get"],
  describe: "fetch by reference",
  builder: (yargs: Argv) =>
    yargs
      .positional("ref", {
        describe: "reference (id | uid | key)",
        type: "string",
        demandOption: true,
        coerce: (value: string) => normalizeEntityRef(value),
      })
      .options({
        ...namespaceOption,
        ...itemFormatOption,
        ...fieldsOption,
        ...stageOption,
      }),
  handler: (args: ReadArgs & GlobalOptions & { stage?: string }) =>
    args.stage === undefined
      ? runRead(args)
      : runStagedRead({ ...args, stage: args.stage }),
});
