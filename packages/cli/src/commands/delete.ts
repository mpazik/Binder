import type { Argv } from "yargs";
import { isErr, okVoid } from "@binder/utils";
import {
  createTransactionInput,
  type EntityRef,
  type NamespaceEditable,
  normalizeEntityRef,
} from "@binder/repo";
import { type CommandHandlerWithDb, runtimeWithDb } from "../runtime.ts";
import { stageEdits, withoutAuthor } from "../lib/stage-mutation.ts";

import {
  itemFormatOption,
  namespaceOption,
  stageOption,
  type TxMetadataArgs,
  withTxMetadata,
} from "../cli/options.ts";
import { types } from "../cli/types.ts";
import type { SerializeItemFormat } from "../utils/serialize.ts";

const deleteHandler: CommandHandlerWithDb<
  {
    ref: EntityRef;
    namespace: NamespaceEditable;
    format?: SerializeItemFormat;
    stage?: string;
  } & TxMetadataArgs
> = async (ctx) => {
  const { kg, config, ui, args } = ctx;
  const { tags, message, source, channel } = args.txMeta;
  const input = createTransactionInput(
    config.author,
    args.namespace,
    [{ $ref: args.ref, $delete: true }],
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

  await ui.printTransaction(kg, result.data, args.format ?? "concise");
  if (!args.format) ui.println(String(args.ref));
  return okVoid;
};

export const DeleteCommand = types({
  command: "delete <ref>",
  aliases: ["remove"],
  describe: "delete by reference",
  builder: (yargs: Argv) =>
    withTxMetadata(
      yargs
        .positional("ref", {
          describe: "reference (id | uid | key)",
          type: "string",
          demandOption: true,
          coerce: (value: string) => normalizeEntityRef(value),
        })
        .options({ ...namespaceOption, ...itemFormatOption, ...stageOption }),
    ),
  handler: runtimeWithDb(deleteHandler),
});
