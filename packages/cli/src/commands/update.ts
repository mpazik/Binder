import type { Argv } from "yargs";
import { fail, isErr, okVoid } from "@binder/utils";
import {
  createTransactionInput,
  type EntityRef,
  type EntityUpdate,
  EntityUpdateInputSchema,
  type NamespaceEditable,
  normalizeEntityRef,
} from "@binder/repo";
import { type CommandHandlerWithDb, runtimeWithDb } from "../runtime.ts";
import {
  createPatchExamples,
  parsePatches,
  patchesDescription,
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

const updateHandler: CommandHandlerWithDb<
  {
    ref?: EntityRef;
    patches: string[];
    namespace: NamespaceEditable;
    format?: SerializeItemFormat;
    stage?: string;
  } & TxMetadataArgs
> = async (ctx) => {
  const { kg, config, ui, args } = ctx;
  const hasPositionalArgs = args.ref !== undefined || args.patches.length > 0;

  if (isStdinPiped()) {
    if (hasPositionalArgs)
      return fail(
        "conflicting-input",
        "Cannot combine stdin with positional arguments",
      );

    const inputsResult = await readStdinAsArray(EntityUpdateInputSchema);
    if (isErr(inputsResult)) return inputsResult;

    const inputs = inputsResult.data as EntityUpdate<typeof args.namespace>[];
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
        display: "full",
      });

    const result = await kg.update(input);
    if (isErr(result)) return result;

    await ui.printTransaction(kg, result.data, args.format ?? "full");
    if (!args.format)
      for (const ref of mutationRefs(args.namespace, inputs, result.data))
        ui.println(ref);
    return okVoid;
  }

  if (!args.ref)
    return fail(
      "missing-ref",
      "Provide a reference (e.g., binder update <ref>) or pipe data via stdin",
    );

  const schemaResult =
    args.stage === undefined
      ? await kg.getSchema(args.namespace)
      : await createStages(ctx).getSchema(args.stage, args.namespace);
  if (isErr(schemaResult)) return schemaResult;

  const fieldsResult = parsePatches(args.patches, schemaResult.data);
  if (isErr(fieldsResult)) return fieldsResult;

  const entityInput = {
    $ref: args.ref,
    ...fieldsResult.data,
  } as EntityUpdate<typeof args.namespace>;

  const { tags, message, source, channel } = args.txMeta;
  const input = createTransactionInput(
    config.author,
    args.namespace,
    [entityInput],
    tags,
    message,
    source,
    channel,
  );
  if (args.stage !== undefined)
    return stageEdits(ctx, args.stage, [withoutAuthor(input)], {
      format: args.format,
      display: "full",
    });

  const result = await kg.update(input);
  if (isErr(result)) return result;

  await ui.printTransaction(kg, result.data, args.format ?? "full");
  if (!args.format)
    for (const ref of mutationRefs(args.namespace, [entityInput], result.data))
      ui.println(ref);
  return okVoid;
};

export const UpdateCommand = types({
  command: "update [ref] [patches..]",
  aliases: ["edit"],
  describe: "update with field=value patches or stdin",
  builder: (yargs: Argv) =>
    withTxMetadata(
      yargs
        .positional("ref", {
          describe: "reference (id | uid | key) - required unless using stdin",
          type: "string",
          coerce: (value: string | undefined) =>
            value ? normalizeEntityRef(value) : undefined,
        })
        .positional("patches", {
          describe: patchesDescription,
          type: "string",
          array: true,
          default: [],
        })
        .options({ ...namespaceOption, ...itemFormatOption, ...stageOption }),
    ).example(createPatchExamples("update <ref>")),
  handler: runtimeWithDb(updateHandler),
});
