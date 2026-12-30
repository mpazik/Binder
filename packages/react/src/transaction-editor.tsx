import { type ReactElement, useEffect, useRef, useState } from "react";
import { type ErrorObject, isErr, ok } from "@binder/utils";
import {
  type EntityRef,
  type FieldKey,
  type Fieldset,
  matchesFilters,
  type RecordSchema,
} from "@binder/repo/model";
import type {
  DataSource,
  PostSaveWarning,
  SavedTransaction,
  StageSource,
  TransactionProposal,
} from "./data-source.ts";
import type { RecordSearch } from "./editor.ts";
import {
  isEdited,
  isLoaded,
  type LoadedTransaction,
  loadTransaction,
  type TransactionRecord,
  type TransactionState,
  type TransactionStatus,
} from "./loaded-transaction.ts";
import {
  draftToInput,
  type FieldErrors,
  findLinkingFields,
  getDraftValues,
  type RecordDraft,
  validateDraft,
} from "./record-draft.ts";
import { saveTransaction } from "./save-transaction.ts";
import {
  canApplyStage,
  canSaveStage,
  defaultStageWording,
  describeConflicts,
  hasConflicts,
  loadStage,
  removeConfig,
  type StagedConfig,
  type StageWording,
} from "./stage.ts";
import { createStageActions, type StageActions } from "./stage-actions.ts";
import {
  type TransactionChangesProps,
  TransactionError,
  TransactionForm,
  TransactionPlaceholder,
} from "./transaction-changes.tsx";
import { StageActionBar } from "./transaction-stage-parts.tsx";
import { useLatest } from "./use-latest.ts";

export type { TransactionRecord, TransactionStatus };

/** The part of the editor that exists only for a stage. */
export type StageState = Omit<
  StageActions,
  "save" | "unstageMissingRecords"
> & {
  name: string;
  author: string;
  configs: StagedConfig[];
  removeConfig: (ref: EntityRef) => void;
  changeCount: number;
  hasConflicts: boolean;
  /** Changes with each load. Use it in the React key of the records. */
  revision: number;
  notice?: string;
  isOutdated: boolean;
  /** `false` while there are unsaved edits or conflicts. */
  canApply: boolean;
};

export type TransactionEditorState =
  | { status: "loading" }
  | {
      status: "failed";
      error: ErrorObject;
      stageName: string;
      /** Exists for a stage that cannot be shown. */
      discardStage?: () => Promise<void>;
      unstageMissingRecords?: () => Promise<void>;
    }
  | { status: "discarded"; stageName: string }
  | {
      status: LoadedTransaction["status"];
      schema: RecordSchema;
      records: TransactionRecord[];
      message: string;
      error?: string;
      warnings: PostSaveWarning[];
      canSave: boolean;
      search: RecordSearch;
      change: (id: number, draft: RecordDraft) => void;
      discard: (id: number) => void;
      setMessage: (message: string) => void;
      /** Saves to the workspace, or to the stage when there is one. */
      save: () => Promise<void>;
      stage?: StageState;
    };

export type LoadedEditor = Extract<
  TransactionEditorState,
  { records: unknown }
>;

export const isEditorLoaded = (
  editor: TransactionEditorState,
): editor is LoadedEditor => "records" in editor;

const createSearch =
  (source: DataSource, { schema, records }: LoadedTransaction): RecordSearch =>
  async (query) => {
    const drafts = records
      .filter(({ draft }) => draft.kind === "create")
      .map(({ draft }) => ({ ...getDraftValues(draft), type: draft.type }))
      .filter((values: Fieldset) =>
        matchesFilters(query.filters ?? {}, values, schema),
      );
    const stored = await source.search(query);
    if (isErr(stored)) return stored;
    return ok({ items: [...drafts, ...stored.data.items] });
  };

const isEmptyValue = (value: unknown) => value === null || value === undefined;

const getInvalidFields = (
  { schema, discardedRefs }: LoadedTransaction,
  draft: RecordDraft,
): FieldErrors => {
  const errors = validateDraft(schema, draft);
  if (draft.kind === "delete") return errors;
  // The repository stores a link by UID without a check that it exists.
  for (const key of findLinkingFields(schema, draft, discardedRefs))
    errors[key] = [...(errors[key] ?? []), "The linked record was discarded"];
  return errors;
};

const getVisibleErrors = (
  state: LoadedTransaction,
  { draft, errors }: TransactionRecord,
): FieldErrors => {
  const values = getDraftValues(draft);
  const invalid = Object.entries(getInvalidFields(state, draft)).filter(
    ([key]) => state.hasTriedToSave || values[key] !== undefined,
  );
  return { ...errors, ...Object.fromEntries(invalid) };
};

const withoutKeys = (errors: FieldErrors, keys: FieldKey[]): FieldErrors =>
  Object.fromEntries(
    Object.entries(errors).filter(([key]) => !keys.includes(key)),
  );

/** After `unconfirmed`, only this editor can find out if the save arrived. */
export type UnsavedChanges = "edited" | "unconfirmed";

const getUnsavedChanges = (state: TransactionState): UnsavedChanges | null => {
  if (state.status === "saving" || state.status === "unconfirmed")
    return "unconfirmed";
  return state.status === "editing" && isEdited(state) ? "edited" : null;
};

export type TransactionEditorOptions = {
  /** The workspace that the changes are compared with. */
  dataSource: DataSource;
  /** Called when the changes are in the workspace. */
  onSaved?: (saved: SavedTransaction) => void;
  /** Receives `null` when nothing is lost, also when the editor closes. */
  onUnsavedChange?: (unsaved: UnsavedChanges | null) => void;
} & (
  | {
      /** The initial changes. To load other changes, change the React key. */
      proposal: TransactionProposal;
      stage?: undefined;
      stageWording?: undefined;
      onStaged?: undefined;
      onDiscarded?: undefined;
    }
  | {
      /**
       * Edits the changes of this stage. Save writes to the stage, and only
       * Apply writes to the workspace. To load another stage, change the React
       * key.
       */
      stage: StageSource;
      stageWording?: StageWording;
      proposal?: undefined;
      /** Called when edits are saved to the stage. */
      onStaged?: () => void;
      onDiscarded?: () => void;
    }
);

const load = async ({
  dataSource,
  stage,
  stageWording = defaultStageWording,
  proposal,
}: TransactionEditorOptions): Promise<TransactionState> => {
  if (stage) return loadStage(dataSource, stage, 0, stageWording.name);
  const loaded = await loadTransaction(dataSource, proposal);
  return isErr(loaded)
    ? { status: "failed", error: loaded.error }
    : loaded.data;
};

const useReportUnsaved = (
  onUnsavedChange: TransactionEditorOptions["onUnsavedChange"],
) => {
  const latestCallback = useLatest(onUnsavedChange);
  const reported = useRef<UnsavedChanges | null>(null);
  const isClosed = useRef(false);
  const report = (unsaved: UnsavedChanges | null) => {
    // A save can end after the host has opened another editor.
    if (isClosed.current || unsaved === reported.current) return;
    reported.current = unsaved;
    latestCallback.current?.(unsaved);
  };
  const latestReport = useLatest(report);
  useEffect(() => {
    isClosed.current = false;
    return () => {
      latestReport.current(null);
      isClosed.current = true;
    };
  }, [latestReport]);
  return report;
};

export const useTransactionEditor = (
  options: TransactionEditorOptions,
): TransactionEditorState => {
  const {
    dataSource,
    stageWording = defaultStageWording,
    onSaved,
    onUnsavedChange,
  } = options;
  const [state, setRenderedState] = useState<TransactionState>({
    status: "loading",
  });
  const initial = useRef(options);
  const latestOptions = useLatest(options);
  // Several calls can come before the next render. Each one must see the
  // result of the previous call, or a save could run twice.
  const latest = useRef(state);
  const reportUnsaved = useReportUnsaved(onUnsavedChange);
  const setState = (next: TransactionState) => {
    latest.current = next;
    setRenderedState(next);
    reportUnsaved(getUnsavedChanges(next));
  };

  // Loads once. A host that passes new objects on every render must not reset
  // the edits.
  useEffect(() => {
    let isCurrent = true;
    void load(initial.current).then((loaded) => {
      if (isCurrent) setState(loaded);
    });
    return () => {
      isCurrent = false;
    };
  }, []);

  const { stage } = initial.current;
  const stageActions =
    stage &&
    createStageActions({
      source: initial.current.dataSource,
      stage,
      stageName: stageWording.name,
      getState: () => latest.current,
      setState,
      getCallbacks: () => latestOptions.current,
    });

  if (state.status === "failed")
    return {
      status: "failed",
      error: state.error,
      stageName: stageWording.name,
      discardStage: state.stageHash ? stageActions?.discard : undefined,
      unstageMissingRecords: state.refsMissingInWorkspace?.length
        ? stageActions?.unstageMissingRecords
        : undefined,
    };
  if (state.status === "discarded")
    return { status: "discarded", stageName: stageWording.name };
  if (!isLoaded(state)) return state;

  const { schema } = state;
  const update = (changes: Partial<LoadedTransaction>) =>
    setState({ ...(latest.current as LoadedTransaction), ...changes });
  const edit = (
    getChanges: (current: LoadedTransaction) => Partial<LoadedTransaction>,
  ) => {
    if (latest.current.status === "editing") update(getChanges(latest.current));
  };

  const save = async () => {
    const loaded = latest.current;
    if (loaded.status !== "editing" && loaded.status !== "unconfirmed") return;
    const { records, message, unconfirmedAttempt, unconfirmedOperation } =
      loaded;
    const isInvalid = records.some(
      ({ draft }) => Object.keys(getInvalidFields(loaded, draft)).length > 0,
    );
    if (isInvalid && !unconfirmedAttempt && !unconfirmedOperation)
      return update({
        hasTriedToSave: true,
        error: "Nothing was saved. Correct the marked fields.",
      });
    if (stageActions) return stageActions[unconfirmedOperation ?? "save"]();

    update({ status: "saving", hasTriedToSave: true, error: undefined });
    const result = await saveTransaction(dataSource, {
      schema,
      records,
      message,
      tags: initial.current.proposal?.tags,
      unconfirmedAttempt,
    });
    if (result.status === "unconfirmed")
      return update({
        status: "unconfirmed",
        unconfirmedAttempt: result.attempt,
        error:
          "The server does not respond, so it is not known if the changes were saved. Try again. They will not be saved twice.",
      });
    if (result.status === "rejected")
      return update({
        status: "editing",
        unconfirmedAttempt: undefined,
        records: result.records,
        error: result.error,
      });
    const { warnings } = result;
    update({
      status: "saved",
      unconfirmedAttempt: undefined,
      records: result.records,
      warnings,
    });
    onSaved?.({ warnings });
  };

  return {
    status: state.status,
    schema,
    records: state.records.map((record) => ({
      ...record,
      errors: getVisibleErrors(state, record),
      problems: [
        ...record.problems,
        ...(state.stage
          ? describeConflicts(schema, state.stage, record, stageWording)
          : []),
      ],
    })),
    message: state.message,
    error: state.error,
    warnings: state.warnings,
    canSave:
      state.status === "unconfirmed" ||
      (state.stage
        ? canSaveStage(state)
        : state.status === "editing" &&
          state.records.some(
            ({ draft }) => draftToInput(schema, draft) !== null,
          )),
    search: createSearch(dataSource, state),
    change: (id, draft) => {
      const rendered = state.records.find((record) => record.id === id);
      if (!rendered) return;
      const before = getDraftValues(rendered.draft);
      const edits = Object.fromEntries(
        Object.entries(getDraftValues(draft)).filter(
          ([key, value]) => value !== before[key],
        ),
      );
      edit(({ records }) => ({
        records: records.map((record) =>
          record.id === id && record.draft.kind !== "delete"
            ? {
                ...record,
                draft: {
                  ...record.draft,
                  values: { ...record.draft.values, ...edits },
                },
                errors: withoutKeys(record.errors, Object.keys(edits)),
                problems: [],
              }
            : record,
        ),
      }));
    },
    discard: (id) =>
      edit(({ records, discardedRefs }) => ({
        records: records.filter((record) => record.id !== id),
        discardedRefs: [
          ...discardedRefs,
          ...records.flatMap(({ id: recordId, draft }) =>
            recordId === id && draft.kind === "create"
              ? [draft.values.uid ?? draft.values.key ?? null]
              : [],
          ),
        ],
      })),
    setMessage: (message) => edit(() => ({ message })),
    save,
    stage:
      state.stage && stageActions
        ? {
            name: stageWording.name,
            author: state.stage.author,
            configs: state.stage.configs,
            removeConfig: (ref) =>
              edit((current) => removeConfig(current, ref)),
            revision: state.stage.revision,
            notice: state.stage.notice,
            isOutdated: state.stage.isOutdated,
            changeCount: state.records.length + state.stage.configs.length,
            hasConflicts: hasConflicts(state),
            canApply: canApplyStage(state),
            apply: stageActions.apply,
            discard: stageActions.discard,
            reload: stageActions.reload,
          }
        : undefined,
  };
};

const countActions = (schema: RecordSchema, records: TransactionRecord[]) => {
  const kinds = records
    .filter(({ draft }) => draftToInput(schema, draft) !== null)
    .map(({ draft }) => draft.kind);
  const count = (kind: RecordDraft["kind"]) =>
    kinds.filter((it) => it === kind).length;
  return [
    [count("create"), "new"] as const,
    [count("update"), "changed"] as const,
    [count("delete"), "deleted"] as const,
  ]
    .filter(([total]) => total > 0)
    .map(([total, name]) => `${total} ${name}`)
    .join(", ");
};

const getSaveLabel = (status: TransactionStatus, count: number): string => {
  if (status === "saving") return "Saving…";
  if (status === "unconfirmed") return "Try again";
  return count > 1 ? "Save all" : "Save";
};

export type TransactionEditorProps = TransactionEditorOptions &
  Omit<TransactionChangesProps, "editor" | "editing" | "confirmRemoval">;

export const TransactionEditor = ({
  editors,
  fieldEditors,
  getRecordHref,
  recordItems,
  relationLayouts,
  fields,
  ...options
}: TransactionEditorProps): ReactElement => {
  const editor = useTransactionEditor(options);
  if (!isEditorLoaded(editor))
    return <TransactionPlaceholder editor={editor} />;

  const { schema, records, status, error, stage } = editor;
  const isSaved = status === "saved";
  const hasFooter = stage || editor.canSave || status !== "editing" || error;
  const actions = countActions(schema, records);
  const summary = stage ? (
    <>
      Staged by {stage.author}
      {(status === "editing" || status === "saving") && ", not applied"}
      {actions && `: ${actions}`}
    </>
  ) : (
    records.length > 1 && <>Saved together: {actions}</>
  );
  return (
    <TransactionForm
      editor={editor}
      editors={editors}
      fieldEditors={fieldEditors}
      getRecordHref={getRecordHref}
      recordItems={recordItems}
      relationLayouts={relationLayouts}
      fields={fields}
      header={
        summary &&
        !isSaved && <p data-slot="binder-transaction-summary">{summary}</p>
      }
    >
      <TransactionError editor={editor} />
      {hasFooter && (
        <footer data-slot="binder-transaction-footer">
          {!isSaved && status !== "unknown" && (
            <>
              <input
                data-slot="binder-transaction-message"
                aria-label="Message"
                placeholder="Describe the change (optional)"
                inert={status !== "editing"}
                value={editor.message}
                onChange={(event) => editor.setMessage(event.target.value)}
              />
              {stage && status !== "unconfirmed" ? (
                <StageActionBar
                  stage={stage}
                  isWorking={status === "saving"}
                  canSave={editor.canSave}
                  onSave={() => void editor.save()}
                />
              ) : (
                <button
                  type="button"
                  data-slot="binder-save"
                  // A disabled button would lose the focus during a save.
                  aria-disabled={!editor.canSave}
                  onClick={() => {
                    if (editor.canSave) void editor.save();
                  }}
                >
                  {getSaveLabel(status, records.length)}
                </button>
              )}
            </>
          )}
          <span role="status" data-slot="binder-transaction-status">
            {isSaved && (stage ? "Applied to the workspace" : "Saved")}
          </span>
        </footer>
      )}
    </TransactionForm>
  );
};
