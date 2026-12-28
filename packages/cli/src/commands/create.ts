import type { Argv } from "yargs";
import { fail, isErr, ok } from "@binder/utils";
import {
  createTransactionInput,
  type EntityCreate,
  EntityCreateInputSchema,
  type EntityNsType,
  type NamespaceEditable,
} from "@binder/repo";
import { type CommandHandlerWithDb, runtimeWithDb } from "../runtime.ts";
import {
  createPatchExamples,
  parseCreatePatches,
  parsePatches,
} from "../lib/patch-parser.ts";
import { mutationRefs } from "../lib/mutation-refs.ts";
import { stageEdits, withoutAuthor } from "../lib/stage-mutation.ts";
import { createStages } from "../lib/stages.ts";
import { types } from "../cli/types.ts";
import {
  itemFormatOption,
  namespaceOption,
  stageOption,
  type TxMetadataArgs,
  withTxMetadata,
} from "../cli/options.ts";
import type { SerializeItemFormat } from "../utils/serialize.ts";
import { isStdinPiped, readStdinAsArray } from "../cli/stdin.ts";

const createHandler: CommandHandlerWithDb<
  {
    patches: string[];
    namespace: NamespaceEditable;
    format?: SerializeItemFormat;
    stage?: string;
  } & TxMetadataArgs
> = async (ctx) => {
  const { kg, config, ui, args } = ctx;
  let inputs: EntityCreate<typeof args.namespace>[];

  if (isStdinPiped()) {
    if (args.patches.length > 0)
      return fail(
        "conflicting-input",
        "Cannot combine stdin with positional arguments",
      );

    const inputsResult = await readStdinAsArray(EntityCreateInputSchema);
    if (isErr(inputsResult)) return inputsResult;

    inputs = inputsResult.data as EntityCreate<typeof args.namespace>[];
  } else {
    const parsedResult = parseCreatePatches(args.patches);
    if (isErr(parsedResult)) return parsedResult;
    const { type, fieldPatches } = parsedResult.data;

    const schemaResult =
      args.stage === undefined
        ? await kg.getSchema(args.namespace)
        : await createStages(ctx).getSchema(args.stage, args.namespace);
    if (isErr(schemaResult)) return schemaResult;

    if (!schemaResult.data.types[type])
      return fail(
        "type-not-found",
        `Unknown type '${type}'. Run binder schema to see available types.`,
      );

    const fieldsResult = parsePatches(fieldPatches, schemaResult.data);
    if (isErr(fieldsResult)) return fieldsResult;

    inputs = [
      {
        type: type as EntityNsType[typeof args.namespace],
        ...fieldsResult.data,
      },
    ];
  }

  const { tags, message, source, channel } = args.txMeta;
  const input = createTransactionInput(
    config.author,
    args.namespace,
    inputs,
    tags,
    message,
    source,
    channel,
  );
  if (args.stage !== undefined)
    return stageEdits(ctx, args.stage, [withoutAuthor(input)], {
      format: args.format,
      display: "concise",
    });

  const result = await kg.update(input);
  if (isErr(result)) return result;

  if (args.format) {
    ui.printData(result.data, args.format);
    return ok(undefined);
  }

  await ui.printTransaction(kg, result.data, "concise");
  for (const ref of mutationRefs(args.namespace, inputs, result.data))
    ui.println(ref);
  return ok(undefined);
};

export const CreateCommand = types({
  command: "create [patches..]",
  aliases: ["add"],
  describe: "create with field=value patches or stdin",
  builder: (yargs: Argv) =>
    withTxMetadata(
      yargs
        .positional("patches", {
          describe:
            "type, optional key, then field patches — or all as field=value patches",
          type: "string",
          array: true,
          default: [],
        })
        .options({ ...namespaceOption, ...itemFormatOption, ...stageOption }),
    ).example([
      ["$0 create Task title=Hello", "Create entity"],
      ["$0 create Task my-key title=Hello", "Create with key"],
      ...createPatchExamples("create Task"),
    ]),
  handler: runtimeWithDb(createHandler),
});
