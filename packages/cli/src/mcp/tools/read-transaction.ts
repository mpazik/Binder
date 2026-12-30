import { z } from "zod";
import { isErr, ok } from "@binder/utils";
import { normalizeEntityRef } from "@binder/repo";
import { serialize } from "../../utils/serialize.ts";
import { defineTool } from "./types.ts";

export const readTransactionToolName = "read_transaction";

export const readTransactionTool = defineTool({
  name: readTransactionToolName,
  description: `Read one committed transaction: who changed what, with the old and new values.

To read changes that are not committed, use the 'stage' tool.`,
  parameters: z.object({
    ref: z
      .union([z.string(), z.number().int()])
      .describe(
        "Id or complete hash of the transaction. After an undo, a later transaction can get the same id, so prefer the hash.",
      ),
  }),
  annotation: {
    readOnly: true,
  },
  async execute({ ref }, { kg }) {
    const transaction = await kg.fetchTransaction(
      normalizeEntityRef<"transaction">(ref),
    );
    if (isErr(transaction)) return transaction;
    const { id, hash } = transaction.data;
    return ok({
      metadata: { transactionId: id, transactionHash: hash },
      output: serialize(transaction.data, "yaml"),
      structuredData: transaction.data,
    });
  },
});
