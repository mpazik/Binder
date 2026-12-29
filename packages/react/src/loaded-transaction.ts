import {
  type ErrorObject,
  fail,
  isEqual,
  isErr,
  ok,
  type ResultAsync,
} from "@binder/utils";
import {
  createUid,
  type EntityChangesetInput,
  type EntityRef,
  type FieldChangesetInput,
  type FieldKey,
  type Fieldset,
  type FieldValue,
  getEntityInputRef,
  isEntityCreate,
  type RecordSchema,
} from "@binder/repo/model";
import type {
  DataSource,
  PostSaveWarning,
  TransactionProposal,
} from "./data-source.ts";
import {
  createRecordDraft,
  draftToInput,
  type FieldErrors,
  type RecordDraft,
  replaceDraftRefs,
} from "./record-draft.ts";
import type { SaveAttempt } from "./save-transaction.ts";
import type { LoadedStage, StageOperation } from "./stage.ts";

export type TransactionRecord = {
  id: number;
  draft: RecordDraft;
  hasProposedValues: boolean;
  errors: FieldErrors;
  problems: string[];
  /** Staged fields that the workspace changed since. A save keeps them. */
  conflicts: FieldKey[];
};

/**
 * `unknown` ends an apply or a discard whose answer was lost, when the stage
 * can no longer tell what happened.
 */
export type TransactionStatus =
  "editing" | "saving" | "unconfirmed" | "saved" | "unknown";

export type LoadedTransaction = {
  status: TransactionStatus;
  schema: RecordSchema;
  records: TransactionRecord[];
  discardedRefs: FieldValue[];
  message: string;
  /** What the editor showed first. A difference is an unsaved edit. */
  loadedContent: unknown;
  hasTriedToSave: boolean;
  unconfirmedAttempt?: SaveAttempt;
  warnings: PostSaveWarning[];
  error?: string;
  stage?: LoadedStage;
  unconfirmedOperation?: StageOperation;
};

export type TransactionState =
  | { status: "loading" }
  /** With a hash, the stage was read, so the user can discard it. */
  | {
      status: "failed";
      error: ErrorObject;
      stageHash?: string;
      refsMissingInWorkspace?: EntityRef[];
    }
  | { status: "discarded" }
  | LoadedTransaction;

export const isLoaded = (state: TransactionState): state is LoadedTransaction =>
  "records" in state;

const getContent = ({
  schema,
  records,
  message,
}: Pick<LoadedTransaction, "schema" | "records" | "message">) => ({
  records: records.map(({ draft }) => draftToInput(schema, draft)),
  message,
});

export const isEdited = (state: LoadedTransaction): boolean =>
  !isEqual(getContent(state), state.loadedContent) ||
  (state.stage?.removedConfigRefs.length ?? 0) > 0;

const loadBase = async (
  source: DataSource,
  recordInput: FieldChangesetInput,
): ResultAsync<Fieldset | undefined> => {
  const input = recordInput as EntityChangesetInput<"record">;
  if (!isEntityCreate(input))
    return source.fetchEntity(getEntityInputRef(input));

  const ref = recordInput.uid ?? recordInput.key;
  if (ref === undefined || ref === null) return ok(undefined);
  const stored = await source.fetchEntity(ref as EntityRef);
  return isErr(stored) && stored.error.key === "entity-not-found"
    ? ok(undefined)
    : stored;
};

const identityKeys = ["type", "uid", "key"];

const hasProposedValues = (
  schema: RecordSchema,
  draft: RecordDraft,
  proposed: FieldChangesetInput,
): boolean =>
  draft.kind === "create"
    ? Object.keys(proposed).some((key) => !identityKeys.includes(key))
    : draftToInput(schema, draft) !== null;

export const loadTransaction = async (
  source: DataSource,
  proposal: TransactionProposal,
  { canAddUids = true }: { canAddUids?: boolean } = {},
): ResultAsync<LoadedTransaction> => {
  const schema = await source.getRecordSchema();
  if (isErr(schema)) return schema;

  const bases = await Promise.all(
    proposal.records.map((input) => loadBase(source, input)),
  );
  const drafts: RecordDraft[] = [];
  const uids = new Set<unknown>();
  const uidsByKey = new Map<unknown, string>();
  for (const [index, proposed] of proposal.records.entries()) {
    const base = bases[index]!;
    if (isErr(base)) return base;
    const uid = String(base.data?.uid ?? proposed.uid ?? createUid());
    const hasUid = base.data !== undefined || proposed.uid !== undefined;
    const input = hasUid || !canAddUids ? proposed : { ...proposed, uid };
    // The repository would apply only the last change.
    if (uids.has(uid))
      return fail(
        "duplicate-record",
        `The proposal contains the record "${String(base.data?.key ?? uid)}" more than once`,
      );
    uids.add(uid);
    const draft = createRecordDraft(schema.data, input, base.data);
    if (isErr(draft)) return draft;
    drafts.push(draft.data);
    const key = base.data ? base.data.key : proposed.key;
    if (key && (hasUid || canAddUids)) uidsByKey.set(key, uid);
  }
  const content = {
    schema: schema.data,
    records: drafts.map((draft, id) => ({
      id,
      draft: replaceDraftRefs(schema.data, draft, uidsByKey),
      hasProposedValues: hasProposedValues(
        schema.data,
        draft,
        proposal.records[id]!,
      ),
      errors: {},
      problems: [],
      conflicts: [],
    })),
    message: proposal.message ?? "",
  };
  return ok({
    ...content,
    status: "editing",
    discardedRefs: [],
    loadedContent: getContent(content),
    hasTriedToSave: false,
    warnings: [],
  });
};
