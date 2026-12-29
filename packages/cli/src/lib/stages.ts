import { join } from "node:path";
import type {
  EntityRefInput,
  Namespace,
  NamespaceSchema,
  Transaction,
  TransactionHash,
  TransactionInput,
} from "@binder/repo";
import {
  fail,
  isErr,
  ok,
  okVoid,
  type Result,
  type ResultAsync,
  wrapError,
} from "@binder/utils";
import { STAGING_DIR } from "../config.ts";
import type { RuntimeContextWithDb } from "../runtime.ts";
import {
  checkDraft,
  draftToTransactionInput,
  editDraft,
  type EditedDraft,
  parseDraft,
  previewDraft,
  serializeDraft,
  unstageChanges,
  type StageDraft,
  type StageEdit,
} from "./stage-draft.ts";
import { calculateContentHash } from "./snapshot.ts";
import {
  type UpdateOutcome,
  updateWithWarnings,
} from "./update-with-warnings.ts";

export type { StageEdit } from "./stage-draft.ts";

const STAGE_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const STAGE_FILE_SUFFIX = ".yaml";
const MAX_APPLY_ATTEMPTS = 5;
const STAGE_HASH_LENGTH = 16;

export const STAGE_WARNING_SOURCE = "stage";

export type Stage = StageDraft & { hash: string };

export type EditedStage = Omit<EditedDraft, "draft"> & { stage: Stage };

export type StageSummary = {
  name: string;
  hash: string;
  author: string;
  message?: string;
  records: number;
  configs: number;
};

/** With the `hash` that was read, a stage that changed since then is refused. */
type ExpectedStage = { hash?: string };

/**
 * An edit settles the conflicts of its fields with the current workspace
 * values. With the `previous` transaction that was read, a workspace that
 * changed since then is refused, so no unseen value is settled.
 */
type StageEditOptions = ExpectedStage & {
  previous?: TransactionHash;
  unstage?: EntityRefInput[];
};

/**
 * Named transactions that are prepared but not committed. Each stage is one
 * transaction input in one YAML file. A failed call leaves the file unchanged.
 */
export type Stages = {
  list: () => ResultAsync<StageSummary[]>;
  read: (name: string) => ResultAsync<Stage>;
  /** Creates the stage if it does not exist, unless a `hash` is given. */
  edit: (
    name: string,
    edits: StageEdit[],
    options?: StageEditOptions,
  ) => ResultAsync<EditedStage>;
  /**
   * Calls `read` while the workspace shows the staged transaction as applied.
   * Do not commit inside `read`.
   */
  preview: <T>(
    name: string,
    read: (transaction: Transaction) => ResultAsync<T>,
  ) => ResultAsync<T>;
  /** Also accepts a stage that does not exist yet. */
  getSchema: <N extends Namespace>(
    name: string,
    namespace: N,
  ) => ResultAsync<NamespaceSchema<N>>;
  validate: (name: string) => ResultAsync<Transaction>;
  /**
   * Commits the staged transaction and removes the stage. Fails with
   * `stage-conflict` when someone changed a field that the stage also changes.
   * `Err` means that nothing was committed.
   */
  apply: (name: string, options?: ExpectedStage) => ResultAsync<UpdateOutcome>;
  discard: (name: string, options?: ExpectedStage) => ResultAsync<void>;
};

type StagesCtx = Pick<RuntimeContextWithDb, "fs" | "kg" | "config">;

const hashStage = (content: string): string =>
  calculateContentHash(content).slice(0, STAGE_HASH_LENGTH);

const checkHash = (
  name: string,
  hash: string,
  expected: string | undefined,
): Result<void> =>
  expected === undefined || expected === hash
    ? okVoid
    : fail(
        "stage-changed",
        `Stage '${name}' changed: its hash is ${hash}, not ${expected}`,
        { suggestion: `Run 'binder stage show ${name}' to review it again` },
      );

export const createStages = ({ fs, kg, config }: StagesCtx): Stages => {
  const dir = join(config.paths.data, STAGING_DIR);

  const getPath = (name: string) =>
    STAGE_NAME_PATTERN.test(name)
      ? ok(join(dir, `${name}${STAGE_FILE_SUFFIX}`))
      : fail(
          "invalid-stage-name",
          `Stage name "${name}" must have only lowercase letters, digits, and single hyphens`,
        );

  /** SQLite's write lock also keeps other processes from changing the file. */
  const withLock = <T>(run: () => ResultAsync<T>): ResultAsync<T> =>
    kg.preview([], run);

  const loadIfExists = async (
    name: string,
  ): ResultAsync<{
    path: string;
    hash: string;
    draft: StageDraft;
  } | null> => {
    const path = getPath(name);
    if (isErr(path)) return path;
    if (!(await fs.exists(path.data))) return ok(null);
    const content = await fs.readFile(path.data);
    if (isErr(content)) return content;
    const draft = parseDraft(content.data, config.author);
    if (isErr(draft))
      return wrapError(draft, `Stage '${name}' is not valid: ${path.data}`);
    return ok({
      path: path.data,
      hash: hashStage(content.data),
      draft: draft.data,
    });
  };

  const load = async (name: string) => {
    const stage = await loadIfExists(name);
    if (isErr(stage)) return stage;
    return stage.data
      ? ok(stage.data)
      : fail("stage-not-found", `Stage '${name}' does not exist`, {
          suggestion: "Run 'binder stage list' to see the stages",
        });
  };

  const save = async (name: string, draft: StageDraft): ResultAsync<Stage> => {
    const path = getPath(name);
    if (isErr(path)) return path;
    const made = await fs.mkdir(dir, { recursive: true });
    if (isErr(made)) return made;
    // Replacing the file in one step keeps the last good draft if the write fails.
    const temporaryPath = `${path.data}.tmp`;
    const content = serializeDraft(draft);
    const written = await fs.writeFile(temporaryPath, content);
    if (isErr(written)) return written;
    const renamed = await fs.renameFile(temporaryPath, path.data);
    if (isErr(renamed)) return renamed;
    return ok({ hash: hashStage(content), ...draft });
  };

  const preview: Stages["preview"] = async (name, read) => {
    const stage = await load(name);
    if (isErr(stage)) return stage;
    return previewDraft(kg, stage.data.draft, read);
  };

  /** An edit that arrived after the commit must not be lost. */
  const removeApplied = (name: string, hash: string): ResultAsync<void> =>
    withLock(async () => {
      const stage = await loadIfExists(name);
      if (isErr(stage)) return stage;
      if (stage.data?.hash !== hash) return okVoid;
      return fs.rm(stage.data.path);
    });

  return {
    list: async () => {
      if (!(await fs.exists(dir))) return ok([]);
      const entries = await fs.readdir(dir);
      if (isErr(entries)) return entries;
      const names = entries.data
        .filter(
          ({ isFile, name }) => isFile && name.endsWith(STAGE_FILE_SUFFIX),
        )
        .map(({ name }) => name.slice(0, -STAGE_FILE_SUFFIX.length))
        .filter((name) => STAGE_NAME_PATTERN.test(name))
        .sort();
      const summaries: StageSummary[] = [];
      for (const name of names) {
        const stage = await load(name);
        if (isErr(stage)) return stage;
        const { author, message, records, configs } = stage.data.draft;
        summaries.push({
          name,
          hash: stage.data.hash,
          author,
          ...(message && { message }),
          records: records?.length ?? 0,
          configs: configs?.length ?? 0,
        });
      }
      return ok(summaries);
    },
    read: async (name) => {
      const stage = await load(name);
      if (isErr(stage)) return stage;
      const { hash, draft } = stage.data;
      return ok({ hash, ...draft });
    },
    edit: (name, edits, { hash, previous, unstage = [] } = {}) =>
      withLock(async () => {
        const mustExist = hash !== undefined || unstage.length > 0;
        const stage = await (mustExist ? load : loadIfExists)(name);
        if (isErr(stage)) return stage;
        if (stage.data) {
          const unchanged = checkHash(name, stage.data.hash, hash);
          if (isErr(unchanged)) return unchanged;
        }
        if (previous !== undefined) {
          const version = await kg.version();
          if (isErr(version)) return version;
          if (version.data.hash !== previous)
            return fail(
              "version-mismatch",
              `The workspace changed: its latest transaction is ${version.data.hash}, not ${previous}`,
            );
        }
        const current =
          stage.data && unstage.length > 0
            ? await unstageChanges(kg, stage.data.draft, unstage, config.author)
            : ok(stage.data?.draft ?? null);
        if (isErr(current)) return current;
        const edited = await editDraft(kg, current.data, edits, config.author);
        if (isErr(edited)) return edited;
        const { draft, editTransactions } = edited.data;
        const saved = await save(name, draft);
        return isErr(saved)
          ? saved
          : ok({ stage: saved.data, editTransactions });
      }),
    preview,
    getSchema: async (name, namespace) => {
      const stage = await loadIfExists(name);
      if (isErr(stage)) return stage;
      return stage.data
        ? previewDraft(kg, stage.data.draft, () => kg.getSchema(namespace))
        : kg.getSchema(namespace);
    },
    validate: async (name) => {
      const stage = await load(name);
      return isErr(stage) ? stage : checkDraft(kg, stage.data.draft);
    },
    apply: async (name, options) => {
      let outcome: Awaited<ResultAsync<UpdateOutcome>> | undefined;
      for (let attempt = 0; attempt < MAX_APPLY_ATTEMPTS; attempt++) {
        const checked = await withLock(async () => {
          const stage = await load(name);
          if (isErr(stage)) return stage;
          const { draft, hash } = stage.data;
          const unchanged = checkHash(name, hash, options?.hash);
          if (isErr(unchanged)) return unchanged;
          const transaction = await checkDraft(kg, draft);
          if (isErr(transaction)) return transaction;
          const { records, configs } = transaction.data;
          if (Object.keys({ ...records, ...configs }).length === 0)
            return fail(
              "stage-empty",
              `Stage '${name}' has no changes to apply`,
              { suggestion: `Run 'binder stage discard ${name}' to remove it` },
            );
          const version = await kg.version();
          if (isErr(version)) return version;
          const input: TransactionInput = draftToTransactionInput(draft);
          return ok({ input, hash, previous: version.data.hash });
        });
        if (isErr(checked)) return checked;
        const { input, hash, previous } = checked.data;

        // The check is valid only for this version of the workspace.
        outcome = await updateWithWarnings(kg, input, { previous });
        if (isErr(outcome)) {
          if (outcome.error.key === "version-mismatch") continue;
          return outcome;
        }
        const removed = await removeApplied(name, hash);
        if (!isErr(removed)) return outcome;
        return ok({
          ...outcome.data,
          warnings: [
            ...outcome.data.warnings,
            { subscriber: STAGE_WARNING_SOURCE, error: removed.error },
          ],
        });
      }
      return outcome!;
    },
    discard: (name, { hash } = {}) =>
      withLock(async () => {
        const path = getPath(name);
        if (isErr(path)) return path;
        if (!(await fs.exists(path.data))) {
          const missing = await load(name);
          return isErr(missing) ? missing : okVoid;
        }
        // A stage with an invalid file can also be discarded.
        if (hash !== undefined) {
          const content = await fs.readFile(path.data);
          if (isErr(content)) return content;
          const unchanged = checkHash(name, hashStage(content.data), hash);
          if (isErr(unchanged)) return unchanged;
        }
        return fs.rm(path.data);
      }),
  };
};
