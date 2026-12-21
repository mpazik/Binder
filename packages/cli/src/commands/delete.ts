import type { Argv } from "yargs";
import { isErr, okVoid } from "@binder/utils";
import {
  createTransactionInput,
  type EntityRef,
  type NamespaceEditable,
  normalizeEntityRef,
} from "@binder/repo";
import { type CommandHandlerWithDb, runtimeWithDb } from "../runtime.ts";

import {
  itemFormatOption,
  namespaceOption,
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
  } & TxMetadataArgs
> = async ({ kg, config, ui, args }) => {
  const { tags, message, source, channel } = args.txMeta;
  const result = await kg.update(
    createTransactionInput(
      config.author,
      args.namespace,
      [{ $ref: args.ref, $delete: true }],
      tags,
      message,
      source,
      channel,
    ),
  );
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
        .options({ ...namespaceOption, ...itemFormatOption }),
    ),
  handler: runtimeWithDb(deleteHandler),
});
