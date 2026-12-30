import {
  fail,
  isErr,
  ok,
  okVoid,
  type ResultAsync,
  tryCatch,
} from "@binder/utils";
import { desc, eq } from "drizzle-orm";
import {
  GENESIS_VERSION,
  type GraphVersion,
  isTransactionId,
  type Transaction,
  type TransactionHash,
  type TransactionRef,
} from "./model";
import type { DbTransaction } from "./db.ts";
import { transactionTable } from "./schema.ts";

const pickDefined = <T extends Record<string, unknown>>(obj: T): Partial<T> =>
  Object.fromEntries(
    Object.entries(obj).filter(([, v]) => v !== undefined),
  ) as Partial<T>;

/** Extract transaction metadata fields (message, source, channel) from the JSON `fields` column. */
export const unpackTxFields = (
  fields: Record<string, unknown>,
): Pick<Transaction, "message" | "source" | "channel"> => ({
  message: typeof fields.message === "string" ? fields.message : undefined,
  source: typeof fields.source === "string" ? fields.source : undefined,
  channel: typeof fields.channel === "string" ? fields.channel : undefined,
});

/** Maps a raw `transactionTable` row into a {@link Transaction}. */
export const rowToTransaction = (
  row: typeof transactionTable.$inferSelect,
): Transaction => ({
  id: row.id,
  hash: row.hash,
  previous: row.previous,
  records: row.records,
  configs: row.configs,
  author: row.author ?? undefined,
  createdAt: row.createdAt,
  tags: row.tags,
  ...unpackTxFields(row.fields as Record<string, unknown>),
});

export const getVersion = async (
  tx: DbTransaction,
): ResultAsync<GraphVersion> => {
  return tryCatch(
    tx
      .select({
        id: transactionTable.id,
        hash: transactionTable.hash,
        updatedAt: transactionTable.createdAt,
      })
      .from(transactionTable)
      .orderBy(desc(transactionTable.id))
      .limit(1)
      .then((result) => {
        if (result.length === 0) {
          return GENESIS_VERSION;
        }
        return result[0];
      }),
  );
};

export const fetchTransaction = async (
  tx: DbTransaction,
  ref: TransactionRef,
): ResultAsync<Transaction> => {
  const rows = await tryCatch(
    tx
      .select()
      .from(transactionTable)
      .where(
        isTransactionId(ref)
          ? eq(transactionTable.id, ref)
          : eq(transactionTable.hash, ref),
      )
      .limit(1)
      .then((result) => result),
  );
  if (isErr(rows)) return rows;
  const row = rows.data[0];
  return row
    ? ok(rowToTransaction(row))
    : fail("transaction-not-found", `Transaction not found: ${ref}`);
};

/**
 * Fails unless `expected` is the hash of the latest transaction. The error data
 * has the `transaction` that was committed directly after `expected`, if any.
 */
export const checkLatestHash = async (
  tx: DbTransaction,
  expected: TransactionHash,
): ResultAsync<void> => {
  const versionResult = await getVersion(tx);
  if (isErr(versionResult)) return versionResult;
  const { hash } = versionResult.data;
  if (hash === expected) return okVoid;

  const nextResult = await tryCatch(
    tx
      .select()
      .from(transactionTable)
      .where(eq(transactionTable.previous, expected))
      .limit(1)
      .then((rows) => rows.map(rowToTransaction)),
  );
  if (isErr(nextResult)) return nextResult;
  return fail(
    "version-mismatch",
    `The latest transaction is ${hash}, not ${expected}`,
    { data: { transaction: nextResult.data[0] } },
  );
};

export const saveTransaction = async (
  tx: DbTransaction,
  transaction: Transaction,
): ResultAsync<void> => {
  const fields = pickDefined({
    message: transaction.message,
    source: transaction.source,
    channel: transaction.channel,
  });
  return tryCatch(
    async () =>
      await tx.insert(transactionTable).values({
        id: transaction.id,
        hash: transaction.hash,
        previous: transaction.previous,
        records: transaction.records,
        configs: transaction.configs,
        author: transaction.author,
        fields: Object.keys(fields).length > 0 ? fields : {},
        tags: transaction.tags,
        createdAt: transaction.createdAt,
      }),
  );
};
