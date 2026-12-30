import {
  isErr,
  newIsoTimestamp,
  objEntries,
  objKeys,
  ok,
  type ResultAsync,
} from "@binder/utils";
import {
  type ChangesetsInput,
  type ConfigSchema,
  type EntitiesChangeset,
  type Fieldset,
  incrementEntityId,
  isPatchChange,
  isSeqChange,
  isSetChange,
  type NamespaceEditable,
  normalizeValueChange,
  type RecordSchema,
  resolveChangeset,
  type Transaction,
  type TransactionInput,
  withHashTransaction,
} from "./model";
import type { DbTransaction } from "./db.ts";
import { processChangesetInput } from "./changeset-processor";
import { applyConfigChangesetToSchema } from "./changeset-applier.ts";
import { getVersion } from "./transaction-store";
import { fetchEntityFieldset, getLastEntityId } from "./entity-store";

const resolveEntitiesChangesets = async <N extends NamespaceEditable>(
  tx: DbTransaction,
  namespace: N,
  changesets: EntitiesChangeset<N>,
): ResultAsync<EntitiesChangeset<N>> => {
  const resolved = { ...changesets };
  for (const [ref, changeset] of objEntries(changesets)) {
    const editedKeys = objKeys(changeset).filter((key) => {
      const change = normalizeValueChange(changeset[key]);
      return isSeqChange(change) || isPatchChange(change);
    });
    if (editedKeys.length === 0) continue;

    const idChange =
      changeset.id === undefined ? null : normalizeValueChange(changeset.id);
    const isCreate =
      idChange !== null && isSetChange(idChange) && idChange.length === 2;
    let fields: Fieldset = {};
    if (!isCreate) {
      const fieldsResult = await fetchEntityFieldset(
        tx,
        namespace,
        ref,
        editedKeys,
      );
      if (isErr(fieldsResult)) return fieldsResult;
      fields = fieldsResult.data;
    }
    const resolvedResult = resolveChangeset(fields, changeset);
    if (isErr(resolvedResult)) return resolvedResult;
    resolved[ref] = resolvedResult.data;
  }
  return ok(resolved);
};

export const processTransactionInput = async (
  tx: DbTransaction,
  input: TransactionInput,
  recordSchema: RecordSchema,
  configSchema: ConfigSchema,
): ResultAsync<Transaction> => {
  const createdAt = input.createdAt ?? newIsoTimestamp();

  const [lastRecordIdResult, lastConfigIdResult, versionResult] =
    await Promise.all([
      getLastEntityId(tx, "record"),
      getLastEntityId(tx, "config"),
      getVersion(tx),
    ]);
  if (isErr(lastRecordIdResult)) return lastRecordIdResult;
  if (isErr(lastConfigIdResult)) return lastConfigIdResult;
  if (isErr(versionResult)) return versionResult;

  const configsResult = await processChangesetInput(
    tx,
    "config",
    (input.configs ?? []) as ChangesetsInput,
    configSchema,
    lastConfigIdResult.data,
  );

  if (isErr(configsResult)) return configsResult;

  const updatedSchema = applyConfigChangesetToSchema(
    recordSchema,
    configsResult.data,
  );

  const recordsResult = await processChangesetInput(
    tx,
    "record",
    (input.records ?? []) as ChangesetsInput,
    updatedSchema,
    lastRecordIdResult.data,
  );
  if (isErr(recordsResult)) return recordsResult;

  const configsResolved = await resolveEntitiesChangesets(
    tx,
    "config",
    configsResult.data,
  );
  if (isErr(configsResolved)) return configsResolved;
  const recordsResolved = await resolveEntitiesChangesets(
    tx,
    "record",
    recordsResult.data,
  );
  if (isErr(recordsResolved)) return recordsResolved;

  return ok(
    await withHashTransaction(
      configSchema,
      updatedSchema,
      {
        previous: versionResult.data.hash,
        author: input.author ?? "",
        createdAt,
        records: recordsResolved.data,
        configs: configsResolved.data,
        tags: input.tags ?? [],
        message: input.message,
        source: input.source,
        channel: input.channel,
      },
      incrementEntityId(versionResult.data.id),
    ),
  );
};
