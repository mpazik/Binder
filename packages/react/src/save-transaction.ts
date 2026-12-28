import {
  type ErrorObject,
  isErr,
  type IsoTimestamp,
  ok,
  type ResultAsync,
} from "@binder/utils";
import {
  type EntityRef,
  type FieldValue,
  type RecordSchema,
  serializeFieldValue,
} from "@binder/repo/model";
import type {
  DataSource,
  PostSaveWarning,
  SavedTransaction,
  TransactInput,
  TransactionProposal,
} from "./data-source.ts";
import {
  draftToInput,
  type FieldErrors,
  getDraftFields,
  rebaseDraft,
} from "./record-draft.ts";
import type { TransactionRecord } from "./loaded-transaction.ts";

const RETRY_DELAYS_MS = [300, 1200];
const MAX_ATTEMPTS = 5;

export const describeError = (error: ErrorObject): string =>
  error.message ?? error.key;

const isStored = async (
  source: DataSource,
  ref: FieldValue | undefined,
): ResultAsync<boolean> => {
  if (!ref) return ok(false);
  const stored = await source.fetchEntity(ref as EntityRef);
  if (!isErr(stored)) return ok(true);
  return stored.error.key === "entity-not-found" ? ok(false) : stored;
};

const refreshRecords = async (
  source: DataSource,
  schema: RecordSchema,
  records: TransactionRecord[],
): ResultAsync<{ records: TransactionRecord[]; hasConflicts: boolean }> => {
  let hasConflicts = false;
  const refreshed: TransactionRecord[] = [];
  for (const record of records) {
    const { draft } = record;
    if (draft.kind === "create") {
      // The repository would update the other record instead of creating one.
      const { key, uid } = draft.values;
      const isKeyStored = await isStored(source, key);
      if (isErr(isKeyStored)) return isKeyStored;
      const isUidStored = await isStored(source, uid);
      if (isErr(isUidStored)) return isUidStored;
      const isKeyRepeated = records.some(
        (other) =>
          other.id !== record.id &&
          other.draft.kind === "create" &&
          Boolean(key) &&
          other.draft.values.key === key,
      );
      const isKeyTaken = isKeyStored.data || isKeyRepeated;
      hasConflicts ||= isKeyTaken || isUidStored.data;
      refreshed.push({
        ...record,
        errors: isKeyTaken ? { key: ["Another record has this key"] } : {},
        problems:
          isUidStored.data && !isKeyTaken ? ["This record already exists"] : [],
      });
      continue;
    }
    const latest = await source.fetchEntity(draft.base.uid as EntityRef);
    if (isErr(latest)) return latest;
    const rebased = rebaseDraft(draft, latest.data);
    const isConflicting = rebased.conflicts.length > 0;
    hasConflicts ||= isConflicting;
    const errors: FieldErrors = {};
    if (draft.kind === "update")
      for (const key of rebased.conflicts) {
        const field = schema.fields[key];
        const value = field
          ? serializeFieldValue(latest.data[key], field)
          : String(latest.data[key]);
        errors[key] = [
          `Someone changed this to "${value}". Save again to replace it.`,
        ];
      }
    refreshed.push({
      ...record,
      draft: rebased.draft,
      errors,
      problems:
        draft.kind === "delete" && isConflicting
          ? ["Someone changed this record. Save again to delete it."]
          : [],
    });
  }
  return ok({ records: refreshed, hasConflicts });
};

type SaveProblem = { index: number; field?: string; message: string };

const isSaveProblem = (value: unknown): value is SaveProblem =>
  typeof value === "object" &&
  value !== null &&
  "index" in value &&
  typeof value.index === "number" &&
  "message" in value &&
  typeof value.message === "string" &&
  !("namespace" in value && value.namespace === "config");

export const getSaveProblems = (error: ErrorObject): SaveProblem[] => {
  const problems = (error.data as { errors?: unknown } | undefined)?.errors;
  return Array.isArray(problems) ? problems.filter(isSaveProblem) : [];
};

export const addSaveProblems = (
  schema: RecordSchema,
  record: TransactionRecord,
  problems: SaveProblem[],
): TransactionRecord => {
  const visibleKeys = getDraftFields(schema, record.draft).map(
    ({ field }) => field.key as string,
  );
  const errors: FieldErrors = {};
  const otherProblems: string[] = [];
  for (const { field, message } of problems) {
    if (field && record.draft.kind !== "delete" && visibleKeys.includes(field))
      errors[field] = [...(errors[field] ?? []), message];
    else otherProblems.push(field ? `${field}: ${message}` : message);
  }
  return { ...record, errors, problems: otherProblems };
};

export type SaveAttempt = {
  input: TransactInput;
  sentIds: number[];
  rebasedRecords: TransactionRecord[];
};

export type SaveResult =
  | {
      status: "saved";
      records: TransactionRecord[];
      warnings: PostSaveWarning[];
    }
  | { status: "rejected"; records: TransactionRecord[]; error: string }
  | { status: "unconfirmed"; attempt: SaveAttempt };

const isSavedByInput = (error: ErrorObject, input: TransactInput): boolean => {
  const { transaction } = (error.data ?? {}) as {
    transaction?: { createdAt?: string };
  };
  return (
    error.key === "version-mismatch" &&
    transaction?.createdAt === input.createdAt
  );
};

const sendAgainWhileUnconfirmed = async (
  source: DataSource,
  input: TransactInput,
  isSentBefore: boolean,
): ResultAsync<SavedTransaction> => {
  let canBeSaved = isSentBefore;
  let result = await source.transact(input);
  for (const delay of RETRY_DELAYS_MS) {
    if (!isErr(result) || result.error.key !== "transaction-unconfirmed") break;
    canBeSaved = true;
    await new Promise((resolve) => setTimeout(resolve, delay));
    result = await source.transact(input);
  }
  // Another transaction can have the same time. A first attempt is never the
  // one that was saved.
  return canBeSaved && isErr(result) && isSavedByInput(result.error, input)
    ? ok({ warnings: [] })
    : result;
};

export type SaveRequest = Pick<TransactionProposal, "message" | "tags"> & {
  schema: RecordSchema;
  records: TransactionRecord[];
  unconfirmedAttempt?: SaveAttempt;
};

export const saveTransaction = async (
  source: DataSource,
  { schema, message, tags, unconfirmedAttempt, ...request }: SaveRequest,
): Promise<SaveResult> => {
  let { records } = request;
  let attempt = unconfirmedAttempt;
  const reject = (error: string): SaveResult => ({
    status: "rejected",
    records,
    error,
  });

  for (let count = 0; count < MAX_ATTEMPTS; count++) {
    if (!attempt) {
      // The version is read first. A change that arrives during or after the
      // check then makes the save fail instead of being overwritten.
      const version = await source.getVersion();
      if (isErr(version)) return reject(describeError(version.error));
      const refreshed = await refreshRecords(source, schema, records);
      if (isErr(refreshed)) return reject(describeError(refreshed.error));
      records = refreshed.data.records;
      if (refreshed.data.hasConflicts)
        return reject("Nothing was saved. Check the marked fields.");

      const changed = records.flatMap(({ id, draft }) => {
        const input = draftToInput(schema, draft);
        return input ? [{ id, input }] : [];
      });
      const isAlreadyDoneBySomeoneElse = changed.length === 0;
      if (isAlreadyDoneBySomeoneElse)
        return { status: "saved", records, warnings: [] };
      attempt = {
        input: {
          previous: version.data,
          createdAt: new Date().toISOString() as IsoTimestamp,
          records: changed.map(({ input }) => input),
          ...(message?.trim() && { message: message.trim() }),
          ...(tags?.length && { tags }),
        },
        sentIds: changed.map(({ id }) => id),
        rebasedRecords: records,
      };
    }

    const { input, sentIds } = attempt;
    records = attempt.rebasedRecords;
    const result = await sendAgainWhileUnconfirmed(
      source,
      input,
      attempt === unconfirmedAttempt,
    );
    if (!isErr(result))
      return { status: "saved", records, warnings: result.data.warnings };

    const { error } = result;
    if (error.key === "transaction-unconfirmed")
      return { status: "unconfirmed", attempt };
    if (error.key !== "version-mismatch") {
      const problems = getSaveProblems(error);
      records = records.map((record) =>
        addSaveProblems(
          schema,
          record,
          problems.filter(({ index }) => sentIds[index] === record.id),
        ),
      );
      return reject(
        problems.length > 0
          ? "Nothing was saved. Correct the marked fields."
          : describeError(error),
      );
    }
    attempt = undefined;
  }
  return reject(
    "Nothing was saved, because other changes keep arriving. Save again.",
  );
};
