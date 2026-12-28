import type {
  EntityChangesetInput,
  NamespaceEditable,
  TransactionInput,
} from "@binder/repo";
import { isErr, ok, okVoid, omit, type ResultAsync } from "@binder/utils";
import { resolveTransactionDisplayKeys } from "../cli/ui.ts";
import type { RuntimeContextWithDb } from "../runtime.ts";
import type { SerializeItemFormat } from "../utils/serialize.ts";
import { mutationRefs } from "./mutation-refs.ts";
import { createStages, type StageEdit } from "./stages.ts";

type StageMutationCtx = Pick<
  RuntimeContextWithDb,
  "fs" | "kg" | "config" | "ui"
>;

type StageMutationOutput = {
  format?: SerializeItemFormat;
  display: "concise" | "full";
};

export const stageEdits = async (
  ctx: StageMutationCtx,
  stage: string,
  edits: StageEdit[],
  { format, display }: StageMutationOutput,
): ResultAsync<void> => {
  const { kg, ui } = ctx;
  const stages = createStages(ctx);
  const edited = await stages.edit(stage, edits);
  if (isErr(edited)) return edited;
  const { editTransactions } = edited.data;

  if (format) {
    ui.printData(edited.data.stage, format);
    return okVoid;
  }

  const resolved = await stages.preview(stage, async () =>
    ok(await resolveTransactionDisplayKeys(kg, editTransactions)),
  );
  if (isErr(resolved)) return resolved;
  for (const transaction of resolved.data)
    ui.printStagedTransaction(stage, transaction, display);

  for (const [index, edit] of edits.entries()) {
    const transaction = editTransactions[index]!;
    const inputs: [NamespaceEditable, EntityChangesetInput<any>[]][] = [
      ["config", edit.configs ?? []],
      ["record", edit.records ?? []],
    ];
    for (const [namespace, changesets] of inputs) {
      if (changesets.length === 0) continue;
      for (const ref of mutationRefs(namespace, changesets, transaction))
        ui.println(ref);
    }
  }
  return okVoid;
};

/** The author comes from the configuration, so an existing stage keeps its own. */
export const withoutAuthor = (input: TransactionInput): StageEdit =>
  omit(input, ["author"]) as StageEdit;
