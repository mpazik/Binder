import { basename, join } from "node:path";
import {
  applyConfigChangesetToSchema,
  coreRecordSchema,
  GENESIS_VERSION,
  hashTransaction,
  parseTransaction,
  type RecordSchema,
  serializeTransaction,
  type TransactionHash,
  transactionToCanonical,
  withHashTransaction,
} from "@binder/repo";
import {
  fail,
  getTimestampForFileName,
  isErr,
  isObjectNonEmpty,
  ok,
  readLinesFromBeginning,
  type ResultAsync,
} from "@binder/utils";
import { cliFullConfigSchema } from "../../cli-config-schema.ts";
import type { FileSystem } from "../../lib/filesystem.ts";

export const verifyLog = async (
  fs: FileSystem,
  path: string,
  options?: { verifyIntegrity?: boolean },
): ResultAsync<{ count: number }> => {
  if (!(await fs.exists(path))) return ok({ count: 0 });

  let count = 0;
  let lineNumber = 0;
  let previousHash: TransactionHash = GENESIS_VERSION.hash;
  let schema: RecordSchema = coreRecordSchema();

  for await (const result of readLinesFromBeginning(
    fs,
    path,
    parseTransaction,
  )) {
    lineNumber++;

    if (isErr(result))
      return fail(
        "parse-error",
        `Failed to parse transaction at line ${lineNumber}`,
        {
          data: { line: lineNumber, error: result.error },
        },
      );

    const transaction = result.data;
    if (transaction.previous !== previousHash)
      return fail(
        "chain-error",
        `Transaction chain broken at transaction ${lineNumber}`,
        {
          data: {
            transactionId: transaction.id,
            expectedPrevious: previousHash,
            actualPrevious: transaction.previous,
          },
        },
      );

    if (isObjectNonEmpty(transaction.configs)) {
      schema = applyConfigChangesetToSchema(schema, transaction.configs);
    }

    if (options?.verifyIntegrity) {
      const canonical = transactionToCanonical(
        cliFullConfigSchema,
        schema,
        transaction,
      );
      const expectedHash = await hashTransaction(canonical);

      if (expectedHash !== transaction.hash)
        return fail(
          "hash-mismatch",
          `Transaction hash mismatch at transaction ${lineNumber}`,
          {
            data: {
              transactionId: transaction.id,
              expectedHash,
              actualHash: transaction.hash,
            },
          },
        );
    }

    previousHash = transaction.hash;
    count++;
  }

  return ok({ count });
};

export const rehashLog = async (
  fs: FileSystem,
  path: string,
  options?: { backupDir?: string },
): ResultAsync<{ transactionsRehashed: number; backupPath: string }> => {
  if (!(await fs.exists(path)))
    return fail("file-not-found", "Transaction log file does not exist", {
      data: { path },
    });

  const timestamp = getTimestampForFileName();
  const backupFileName = basename(path).replace(
    /\.jsonl$/,
    `-${timestamp}.jsonl.bac`,
  );
  const backupPath = options?.backupDir
    ? join(options.backupDir, backupFileName)
    : path.replace(/\.jsonl$/, `-${timestamp}.jsonl.bac`);

  let previousHash: TransactionHash = GENESIS_VERSION.hash;
  let schema: RecordSchema = coreRecordSchema();
  const lines: string[] = [];

  for await (const result of readLinesFromBeginning(
    fs,
    path,
    parseTransaction,
  )) {
    if (isErr(result)) return result;

    const tx = { ...result.data, previous: previousHash };
    if (isObjectNonEmpty(tx.configs)) {
      schema = applyConfigChangesetToSchema(schema, tx.configs);
    }
    const rehashedTx = await withHashTransaction(
      cliFullConfigSchema,
      schema,
      tx,
      tx.id,
    );
    lines.push(`${serializeTransaction(rehashedTx)}\n`);
    previousHash = rehashedTx.hash;
  }

  const originalResult = await fs.readFile(path);
  if (isErr(originalResult)) return originalResult;
  const backupResult = await fs.writeFile(backupPath, originalResult.data);
  if (isErr(backupResult)) return backupResult;

  const rehashedPath = `${path}.rehash`;
  const writeResult = await fs.writeFile(rehashedPath, lines.join(""));
  const replaceResult = isErr(writeResult)
    ? writeResult
    : await fs.renameFile(rehashedPath, path);
  if (isErr(replaceResult)) {
    await fs.rm(rehashedPath, { force: true });
    return replaceResult;
  }

  return ok({ transactionsRehashed: lines.length, backupPath });
};
