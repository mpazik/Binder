import {
  createError,
  type ErrorObject,
  isErr,
  omit,
  type ResultAsync,
} from "@binder/utils";
import type {
  EntityRef,
  FieldChangesetInput,
  FieldKey,
  Fieldset,
  FieldValue,
  RecordSchema,
} from "@binder/repo/model";
import type { DataSource, StageEdit, StageSource } from "./data-source.ts";
import {
  isEdited,
  type LoadedTransaction,
  loadTransaction,
  type TransactionRecord,
  type TransactionState,
} from "./loaded-transaction.ts";
import {
  getChangedKeys,
  getDraftValues,
  getInputValue,
  isSameValue,
  type RecordDraft,
} from "./record-draft.ts";

export type StageOperation = "save" | "apply" | "discard";

export type StageWording = {
  name: string;
  resolveConflict?: string;
};

export const defaultStageWording: StageWording = { name: "stage" };

export type StagedConfig = {
  ref: EntityRef;
  kind: RecordDraft["kind"];
  type: string;
  name: string;
  fields: {
    key: string;
    stored: FieldValue | undefined;
    value: FieldValue | undefined;
  }[];
  problems: string[];
};

export type LoadedStage = {
  hash: string;
  author: string;
  /** Can only be removed, because the editor has no form for config records. */
  configs: StagedConfig[];
  removedConfigRefs: EntityRef[];
  /** The records as the stage has them, by record id. */
  drafts: RecordDraft[];
  /** Counts the loads, so that new content does not keep old form states. */
  revision: number;
  notice?: string;
  /** Someone else changed the stage, so the edits here cannot be saved. */
  isOutdated: boolean;
};

type StageProblem = {
  namespace?: string;
  index: number;
  field: string;
  message: string;
};

const getProblems = (error: ErrorObject): StageProblem[] => {
  const { errors } = (error.data ?? {}) as { errors?: unknown };
  return Array.isArray(errors) ? (errors as StageProblem[]) : [];
};

export const describeStageError = (error: ErrorObject): string => {
  const problems = getProblems(error).map(({ message }) => message);
  return [error.message ?? error.key, ...problems].join(". ");
};

const getRef = (draft: RecordDraft): EntityRef | undefined => {
  const { uid, key } = getDraftValues(draft);
  return (uid ?? key ?? undefined) as EntityRef | undefined;
};

const loadConfig = async (
  stage: StageSource,
  input: FieldChangesetInput,
  problems: string[],
): ResultAsync<StagedConfig> => {
  const { $ref, $delete, uid, ...values } = input as Fieldset;
  const isNew = $ref === undefined && values.type !== undefined;
  const found = isNew
    ? undefined
    : await stage.fetchConfig(($ref ?? uid ?? values.key) as EntityRef);
  if (found && isErr(found) && found.error.key !== "entity-not-found")
    return found;
  const stored = found && !isErr(found) ? found.data : {};
  const all = { ...stored, ...values };
  return {
    data: {
      // A record can have the same key, so the UID comes first.
      ref: (uid ?? stored.uid ?? $ref ?? values.key) as EntityRef,
      kind: $delete ? "delete" : isNew ? "create" : "update",
      type: String(all.type ?? "Config"),
      name: String(all.name ?? all.key ?? $ref ?? uid),
      fields: Object.entries(omit(values, ["type"])).map(([key, value]) => ({
        key,
        stored: stored[key],
        value,
      })),
      problems,
    },
  };
};

const findMissingRefs = async (
  fetchStored: (ref: EntityRef) => ResultAsync<Fieldset>,
  inputs: FieldChangesetInput[],
): Promise<EntityRef[]> => {
  const refs = (inputs as Fieldset[])
    .filter(({ type }) => type === undefined)
    .map(({ $ref, uid, key }) => ($ref ?? uid ?? key) as EntityRef);
  const missing: EntityRef[] = [];
  for (const ref of refs) {
    const found = await fetchStored(ref);
    if (isErr(found) && found.error.key === "entity-not-found")
      missing.push(ref);
  }
  return missing;
};

export const loadStage = async (
  source: DataSource,
  stage: StageSource,
  revision: number,
  stageName: string,
): Promise<TransactionState> => {
  const content = await stage.read();
  if (isErr(content)) return { status: "failed", error: content.error };
  const { hash, author, message, records = [], configs = [] } = content.data;
  const failWith = (error: ErrorObject): TransactionState => ({
    status: "failed",
    error,
    stageHash: hash,
  });

  const checked = await stage.validate();
  const conflicts =
    isErr(checked) && checked.error.key === "stage-conflict"
      ? getProblems(checked.error)
      : [];
  const loaded = await loadTransaction(
    { ...source, getRecordSchema: stage.getRecordSchema },
    { message, records },
    // The stage does not know a UID that the editor makes up.
    { canAddUids: false },
  );
  if (isErr(loaded)) {
    // The staged schema also fails to load when a record is missing.
    const refsMissingInWorkspace = [
      ...(await findMissingRefs(source.fetchEntity, records)),
      ...(await findMissingRefs(stage.fetchConfig, configs)),
    ];
    if (refsMissingInWorkspace.length === 0) return failWith(loaded.error);
    return {
      status: "failed",
      error: createError(
        "entity-not-found",
        `It changes records that are no longer in the workspace: ${refsMissingInWorkspace.join(", ")}`,
      ),
      stageHash: hash,
      refsMissingInWorkspace,
    };
  }

  const loadedConfigs: StagedConfig[] = [];
  for (const [index, input] of configs.entries()) {
    const problems = conflicts
      .filter((it) => it.namespace === "config" && it.index === index)
      .map((it) => it.message);
    const config = await loadConfig(stage, input, problems);
    if (isErr(config)) return failWith(config.error);
    loadedConfigs.push(config.data);
  }

  return {
    ...loaded.data,
    records: loaded.data.records.map((record) => ({
      ...record,
      hasProposedValues: true,
      conflicts: conflicts
        .filter((it) => it.namespace !== "config" && it.index === record.id)
        .map((it) => it.field),
    })),
    error:
      isErr(checked) && conflicts.length === 0
        ? `This ${stageName} cannot be applied. ${describeStageError(checked.error)}`
        : undefined,
    stage: {
      hash,
      author,
      configs: loadedConfigs,
      removedConfigRefs: [],
      drafts: loaded.data.records.map(({ draft }) => draft),
      revision,
      isOutdated: false,
    },
  };
};

const getEditedKeys = (staged: RecordDraft, draft: RecordDraft): FieldKey[] => {
  if (draft.kind === "delete") return [];
  const [before, after] = [getDraftValues(staged), draft.values];
  return Object.keys({ ...before, ...after }).filter(
    (key) => !isSameValue(before[key], after[key]),
  );
};

const getOpenConflicts = (
  { drafts }: LoadedStage,
  { id, draft, conflicts }: TransactionRecord,
): FieldKey[] => {
  const editedKeys = getEditedKeys(drafts[id]!, draft);
  return conflicts.filter((key) => !editedKeys.includes(key));
};

export const describeConflicts = (
  schema: RecordSchema,
  stage: LoadedStage,
  record: TransactionRecord,
  { name, resolveConflict }: StageWording,
): string[] => {
  const names = getOpenConflicts(stage, record)
    .map((key) => schema.fields[key]?.name ?? key)
    .join(", ");
  if (!names) return [];
  const isDelete = record.draft.kind === "delete";
  const saveAgain = isDelete
    ? `Save to the ${name} again to delete the record anyway.`
    : `Save to the ${name} again to keep the staged value, or undo the change.`;
  return [
    `The workspace changed ${names} after this ${isDelete ? "delete " : ""}was staged. ${resolveConflict ?? saveAgain}`,
  ];
};

const pickInput = (
  schema: RecordSchema,
  values: Fieldset,
  keys: readonly FieldKey[],
): Fieldset =>
  Object.fromEntries(
    keys.map((key) => [key, getInputValue(schema, key, values[key])]),
  );

const getInputToEdit = (
  schema: RecordSchema,
  staged: RecordDraft,
  { draft, conflicts }: TransactionRecord,
): Fieldset | null => {
  if (draft.kind === "delete")
    return conflicts.length > 0 ? { $delete: true } : null;
  // The stage accepts a conflict only when the field is sent again.
  const keys = [...new Set([...getEditedKeys(staged, draft), ...conflicts])];
  return keys.length > 0 ? pickInput(schema, draft.values, keys) : null;
};

export type StageEditToSend = {
  edit: StageEdit;
  /** The record of each input, to show a problem beside its field. */
  sentIds: number[];
};

/** `null` when an edited record has no UID or key to find it by. */
export const buildStageEdit = (
  { schema, records, message }: LoadedTransaction,
  { hash, drafts, removedConfigRefs }: LoadedStage,
): StageEditToSend | null => {
  const inputs: FieldChangesetInput[] = [];
  const sentIds: number[] = [];
  const unstage = [...removedConfigRefs];
  for (const [id, staged] of drafts.entries()) {
    const record = records.find((it) => it.id === id);
    const input = record && getInputToEdit(schema, staged, record);
    if (record && !input) continue;
    const ref = getRef(staged);
    if (ref === undefined) return null;
    if (!input) {
      unstage.push(ref);
      continue;
    }
    inputs.push({ $ref: ref, ...input } as FieldChangesetInput);
    sentIds.push(id);
  }
  return {
    edit: { hash, message: message.trim(), records: inputs, unstage },
    sentIds,
  };
};

/** Finds out if a save whose answer was lost arrived. */
export const hasEdits = (
  next: LoadedTransaction,
  edited: LoadedTransaction,
  { drafts, removedConfigRefs }: LoadedStage,
): boolean => {
  const find = (draft: RecordDraft) =>
    next.stage?.drafts.find((it) => getRef(it) === getRef(draft));
  return (
    edited.message.trim() === next.message &&
    !next.stage?.configs.some(({ ref }) => removedConfigRefs.includes(ref)) &&
    drafts.every((staged, id) => {
      const record = edited.records.find((it) => it.id === id);
      const stored = find(staged);
      if (!record) return stored === undefined;
      const { draft, conflicts } = record;
      if (draft.kind === "delete") return stored?.kind === "delete";
      const keys = [...getEditedKeys(staged, draft), ...conflicts];
      if (stored?.kind === "delete") return false;
      // A record without a difference from the workspace leaves the stage.
      const values = stored
        ? stored.values
        : staged.kind === "update"
          ? staged.base
          : {};
      return keys.every((key) => isSameValue(values[key], draft.values[key]));
    })
  );
};

/**
 * A stage edit accepts the workspace as it is when the edit arrives. A value
 * that changed after the user last saw it must still be decided by the user.
 */
export const addUnseenConflicts = (
  next: LoadedTransaction,
  { drafts }: LoadedStage,
): LoadedTransaction => ({
  ...next,
  records: next.records.map((record) => {
    const { draft } = record;
    const seen = drafts.find((it) => getRef(it) === getRef(draft));
    if (!seen || seen.kind === "create" || draft.kind === "create")
      return record;
    const keys =
      draft.kind === "delete"
        ? Object.keys({ ...seen.base, ...draft.base })
        : getChangedKeys(draft);
    const unseen = keys.filter(
      (key) => !isSameValue(seen.base[key], draft.base[key]),
    );
    return {
      ...record,
      conflicts: [...new Set([...record.conflicts, ...unseen])],
    };
  }),
});

export const hasAddedRecords = (
  next: LoadedTransaction,
  { drafts }: LoadedStage,
): boolean =>
  next.records.some(
    ({ draft }) => !drafts.some((it) => getRef(it) === getRef(draft)),
  );

export const withStage = (
  state: LoadedTransaction,
  changes: Partial<LoadedStage>,
): LoadedTransaction =>
  state.stage ? { ...state, stage: { ...state.stage, ...changes } } : state;

export const removeConfig = (
  state: LoadedTransaction,
  ref: EntityRef,
): LoadedTransaction =>
  state.stage
    ? withStage(state, {
        configs: state.stage.configs.filter((config) => config.ref !== ref),
        removedConfigRefs: [...state.stage.removedConfigRefs, ref],
      })
    : state;

const hasRecordConflicts = ({ stage, records }: LoadedTransaction): boolean =>
  stage !== undefined &&
  records.some((record) => getOpenConflicts(stage, record).length > 0);

export const hasConflicts = (state: LoadedTransaction): boolean =>
  hasRecordConflicts(state) ||
  (state.stage?.configs.some(({ problems }) => problems.length > 0) ?? false);

export const canSaveStage = (state: LoadedTransaction): boolean =>
  state.status === "editing" &&
  !state.stage?.isOutdated &&
  (isEdited(state) || hasRecordConflicts(state));

/** Apply commits the stored stage, so the user must see exactly that. */
export const canApplyStage = (state: LoadedTransaction): boolean =>
  state.stage !== undefined &&
  state.status === "editing" &&
  !isEdited(state) &&
  !hasConflicts(state) &&
  state.records.length + state.stage.configs.length > 0;
