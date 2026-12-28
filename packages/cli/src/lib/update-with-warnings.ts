import type {
  KnowledgeGraph,
  Transaction,
  TransactionInput,
} from "@binder/repo";
import { type ErrorObject, isErr, ok, type ResultAsync } from "@binder/utils";

export type UpdateWarning = {
  subscriber?: string;
  error: ErrorObject;
};

export type UpdateOutcome = {
  transaction: Transaction;
  warnings: UpdateWarning[];
};

/**
 * `Err` means that nothing was committed. After `Ok`, submitting the input
 * again can apply it twice, even when there are warnings.
 */
export const updateWithWarnings = async (
  kg: KnowledgeGraph,
  input: TransactionInput,
): ResultAsync<UpdateOutcome> => {
  const warnings: UpdateWarning[] = [];
  const result = await kg.update(input, {
    onSubscriberError: (error, { subscriber }) => {
      warnings.push({ ...(subscriber !== undefined && { subscriber }), error });
    },
  });
  if (isErr(result)) return result;
  return ok({ transaction: result.data, warnings });
};
