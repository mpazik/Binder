import type { Argv } from "yargs";
import { isErr, ok, okVoid } from "@binder/utils";
import type { EntityRef } from "@binder/repo";
import { type CommandHandlerWithDb, runtimeWithDb } from "../runtime.ts";
import {
  confirmProtected,
  itemFormatOption,
  listFormatOption,
  yesOption,
} from "../cli/options.ts";
import { types } from "../cli/types.ts";
import {
  formatStagedTransaction,
  resolveTransactionDisplayKey,
} from "../cli/ui.ts";
import { createStages, STAGE_WARNING_SOURCE } from "../lib/stages.ts";
import type {
  SerializeFormat,
  SerializeItemFormat,
} from "../utils/serialize.ts";

const listHandler: CommandHandlerWithDb<{ format?: SerializeFormat }> = async (
  ctx,
) => {
  const stages = await createStages(ctx).list();
  if (isErr(stages)) return stages;
  if (stages.data.length === 0 && !ctx.args.format) {
    ctx.ui.info("No stages");
    return okVoid;
  }
  ctx.ui.printData(stages.data, ctx.args.format);
  return okVoid;
};

const showHandler: CommandHandlerWithDb<{
  name: string;
  format?: SerializeItemFormat;
}> = async (ctx) => {
  const { kg, ui, args } = ctx;
  const stages = createStages(ctx);
  // The hash is read first, so it never belongs to a later version than the
  // changes that are shown.
  const stage = await stages.read(args.name);
  if (isErr(stage)) return stage;
  if (args.format) {
    ui.printData(stage.data, args.format);
    return okVoid;
  }

  const transaction = await stages.preview(args.name, async (staged) =>
    ok(await resolveTransactionDisplayKey(kg, staged)),
  );
  if (isErr(transaction)) return transaction;
  ui.println(
    formatStagedTransaction(
      args.name,
      transaction.data,
      "full",
      stage.data.hash,
    ),
  );
  return okVoid;
};

const validateHandler: CommandHandlerWithDb<{ name: string }> = async (ctx) => {
  const { ui, args } = ctx;
  const transaction = await createStages(ctx).validate(args.name);
  if (isErr(transaction)) return transaction;
  ui.success(`Stage '${args.name}' is valid and can be applied`);
  return okVoid;
};

const unstageHandler: CommandHandlerWithDb<{
  name: string;
  refs: string[];
  hash?: string;
}> = async (ctx) => {
  const { ui, args } = ctx;
  const edited = await createStages(ctx).edit(args.name, [], {
    hash: args.hash,
    unstage: args.refs as EntityRef[],
  });
  if (isErr(edited)) return edited;
  ui.success(
    `Removed the changes of ${args.refs.join(", ")} from stage '${args.name}'`,
  );
  return okVoid;
};

const applyHandler: CommandHandlerWithDb<{
  name: string;
  hash?: string;
  format?: SerializeItemFormat;
}> = async (ctx) => {
  const { kg, ui, args } = ctx;
  const outcome = await createStages(ctx).apply(args.name, {
    hash: args.hash,
  });
  if (isErr(outcome)) return outcome;
  const { transaction, warnings } = outcome.data;
  await ui.printTransaction(kg, transaction, args.format ?? "concise");
  // The runtime already reports the other warnings.
  for (const { subscriber, error } of warnings)
    if (subscriber === STAGE_WARNING_SOURCE)
      ui.warning(
        `Stage '${args.name}' was applied but not removed: ${error.message}`,
      );
  return okVoid;
};

const discardHandler: CommandHandlerWithDb<{
  name: string;
  hash?: string;
  yes?: boolean;
}> = async (ctx) => {
  const { ui, args } = ctx;
  const confirmed = await confirmProtected(
    ui,
    args,
    `Do you want to discard stage '${args.name}'? (yes/no): `,
  );
  if (isErr(confirmed)) return confirmed;
  if (!confirmed.data) {
    ui.info("Discard cancelled");
    return okVoid;
  }
  const discarded = await createStages(ctx).discard(args.name, {
    hash: args.hash,
  });
  if (isErr(discarded)) return discarded;
  ui.success(`Discarded stage '${args.name}'`);
  return okVoid;
};

const hashOption = {
  hash: {
    describe:
      "refuse when the stage no longer has this hash (see binder stage show)",
    type: "string",
    requiresArg: true,
  },
} as const;

const withName = (yargs: Argv) =>
  yargs.positional("name", {
    describe: "stage name",
    type: "string",
    demandOption: true,
  });

export const StageCommand = types({
  command: "stage <command>",
  describe: "manage prepared transactions that are not committed",
  builder: (yargs: Argv) =>
    yargs
      .command(
        types({
          command: "list",
          describe: "list stages",
          builder: (yargs: Argv) => yargs.options(listFormatOption),
          handler: runtimeWithDb(listHandler),
        }),
      )
      .command(
        types({
          command: "show <name>",
          describe: "show the changes that a stage would commit",
          builder: (yargs: Argv) => withName(yargs).options(itemFormatOption),
          handler: runtimeWithDb(showHandler),
        }),
      )
      .command(
        types({
          command: "validate <name>",
          describe: "check that a stage can be applied",
          builder: withName,
          handler: runtimeWithDb(validateHandler),
        }),
      )
      .command(
        types({
          command: "unstage <name> <refs..>",
          describe: "take the changes of records out of a stage",
          builder: (yargs: Argv) =>
            withName(yargs)
              .positional("refs", {
                describe: "references (uid | key) of records or config records",
                type: "string",
                array: true,
                demandOption: true,
              })
              .options(hashOption),
          handler: runtimeWithDb(unstageHandler),
        }),
      )
      .command(
        types({
          command: "apply <name>",
          describe: "commit a stage as one transaction and remove the stage",
          builder: (yargs: Argv) =>
            withName(yargs).options({ ...itemFormatOption, ...hashOption }),
          handler: runtimeWithDb(applyHandler),
        }),
      )
      .command(
        types({
          command: "discard <name>",
          describe: "remove a stage without committing it",
          builder: (yargs: Argv) =>
            withName(yargs).options({ ...yesOption, ...hashOption }),
          handler: runtimeWithDb(discardHandler),
        }),
      )
      .demandCommand(
        1,
        "You need to specify a subcommand: list, show, validate, unstage, apply, discard",
      )
      .example([
        [
          '$0 create Task holiday title="Plan holiday" --stage travel',
          "Add a change to a stage",
        ],
        ["$0 read holiday --stage travel", "Read a record as staged"],
        [
          "$0 stage unstage travel holiday",
          "Take the change of a record out of the stage",
        ],
        ["$0 stage apply travel", "Commit the stage"],
      ]),
  handler: async () => {},
});
