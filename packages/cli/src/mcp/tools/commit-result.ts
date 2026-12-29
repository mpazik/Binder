import { STAGE_WARNING_SOURCE } from "../../lib/stages.ts";
import type {
  UpdateOutcome,
  UpdateWarning,
} from "../../lib/update-with-warnings.ts";

const formatWarning = ({ subscriber, error }: UpdateWarning): string => {
  const { message, cause, suggestion } = error;
  const text =
    subscriber === STAGE_WARNING_SOURCE
      ? `The stage was not removed: ${message}`
      : message;
  return [
    `warning: ${text}`,
    ...(cause ? [`  cause: ${cause.message}`] : []),
    ...(suggestion ? [suggestion] : []),
  ].join("\n");
};

export const createCommitResult = ({
  transaction,
  warnings,
}: UpdateOutcome) => {
  const recordCount = Object.keys(transaction.records).length;
  const configCount = Object.keys(transaction.configs).length;
  const summary = `Transaction ${transaction.id} applied: ${recordCount} record(s), ${configCount} config(s) affected`;

  return {
    metadata: {
      transactionId: transaction.id,
      transactionHash: transaction.hash,
      recordCount,
      configCount,
      warnings,
    },
    output:
      warnings.length === 0
        ? summary
        : [
            summary,
            "The transaction is committed. Do not submit it again.",
            ...warnings.map(formatWarning),
          ].join("\n"),
    structuredData: { ...transaction, warnings } as Record<string, unknown>,
  };
};
