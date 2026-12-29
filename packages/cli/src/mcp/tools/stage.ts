import { z } from "zod";
import { isErr, ok } from "@binder/utils";
import { createStages } from "../../lib/stages.ts";
import { serialize } from "../../utils/serialize.ts";
import { createCommitResult } from "./commit-result.ts";
import { defineTool } from "./types.ts";

export const stageToolName = "stage";

export const stageParameter = z
  .string()
  .optional()
  .describe(
    "Name of a stage, a transaction that is prepared but not committed. Use it instead of the workspace.",
  );

const actionsWithHash = ["apply", "discard"];

export const stageTool = defineTool({
  name: stageToolName,
  description: `Review, commit or discard a stage: one named transaction that is prepared but not committed.

To add changes to a stage or take them out, use the 'transact' tool with 'stage'. To read records as staged, use the 'search' tool with 'stage'.

ACTIONS:
- list: all stages with their hash and number of changes
- show: the staged changes and the hash. 'base' has the workspace values that they replace
- validate: check that the stage can be applied, and get the old and new values
- apply: commit the stage as one transaction and remove the stage
- discard: remove the stage without committing it. It cannot be restored, so ask the user first

'apply' and 'discard' need the 'hash' of the version that was reviewed.

ERRORS:
- stage-changed: the stage changed after you read the hash. Show it and review it again.
- stage-conflict: the workspace changed fields that the stage also changes. Send the value to keep with 'transact' and 'stage', or take the record out with 'unstage'. Then review the stage again.
- stage-empty: there is nothing to apply.`,
  parameters: z
    .object({
      action: z.enum(["list", "show", "validate", "apply", "discard"]),
      name: z
        .string()
        .optional()
        .describe("Name of the stage. Required for all actions except 'list'."),
      hash: z
        .string()
        .optional()
        .describe(
          "Hash of the stage that was reviewed. Required for 'apply' and 'discard'.",
        ),
    })
    .refine(({ action, name }) => action === "list" || name !== undefined, {
      path: ["name"],
      message: "This action needs the name of the stage",
    })
    .refine(
      ({ action, hash }) =>
        !actionsWithHash.includes(action) || hash !== undefined,
      {
        path: ["hash"],
        message:
          "This action needs the hash of the reviewed stage. The action 'show' returns it",
      },
    ),
  annotation: {
    readOnly: false,
    destructive: true,
    idempotent: false,
  },
  async execute({ action, name = "", hash }, context) {
    const stages = createStages(context);

    if (action === "list") {
      const summaries = await stages.list();
      if (isErr(summaries)) return summaries;
      return ok({
        metadata: { count: summaries.data.length },
        output:
          summaries.data.length === 0
            ? "No stages"
            : serialize(summaries.data, "yaml"),
        structuredData: { stages: summaries.data },
      });
    }
    if (action === "show") {
      const stage = await stages.read(name);
      if (isErr(stage)) return stage;
      return ok({
        metadata: { hash: stage.data.hash },
        output: serialize(stage.data, "yaml"),
        structuredData: stage.data,
      });
    }
    if (action === "validate") {
      const transaction = await stages.validate(name);
      if (isErr(transaction)) return transaction;
      const { records, configs } = transaction.data;
      return ok({
        metadata: {},
        output: [
          `Stage '${name}' is valid and can be applied`,
          serialize({ records, configs }, "yaml"),
        ].join("\n"),
        structuredData: transaction.data,
      });
    }
    if (action === "apply") {
      const outcome = await stages.apply(name, { hash });
      return isErr(outcome) ? outcome : ok(createCommitResult(outcome.data));
    }
    const discarded = await stages.discard(name, { hash });
    if (isErr(discarded)) return discarded;
    return ok({
      metadata: {},
      output: `Discarded stage '${name}'. Nothing was committed.`,
    });
  },
});
