import {
  type ReactElement,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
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
import type { FieldsetEditorOptions } from "./fieldset-editor.tsx";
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
import { describeError, saveTransaction } from "./save-transaction.ts";
import {
  canApplyStage,
  canSaveStage,
  describeConflicts,
  hasConflicts,
  loadStage,
  removeConfig,
  type StagedConfig,
} from "./stage.ts";
import { createStageActions, type StageActions } from "./stage-actions.ts";
import {
  FailedStage,
  StageActionBar,
  StagedConfigs,
} from "./transaction-stage-parts.tsx";
import { TransactionRecordEditor } from "./transaction-record-editor.tsx";
import { useLatest } from "./use-latest.ts";

export type { TransactionRecord, TransactionStatus };

/** The part of the editor that exists only for a stage. */
export type StageState = Omit<
  StageActions,
  "save" | "unstageMissingRecords"
> & {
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
      /** Exists for a stage that cannot be shown. */
      discardStage?: () => Promise<void>;
      unstageMissingRecords?: () => Promise<void>;
    }
  | { status: "discarded" }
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
      proposal?: undefined;
      /** Called when edits are saved to the stage. */
      onStaged?: () => void;
      onDiscarded?: () => void;
    }
);

const load = async ({
  dataSource,
  stage,
  proposal,
}: TransactionEditorOptions): Promise<TransactionState> => {
  if (stage) return loadStage(dataSource, stage, 0);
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
  const { dataSource, onSaved, onUnsavedChange } = options;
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
      getState: () => latest.current,
      setState,
      getCallbacks: () => latestOptions.current,
    });

  if (state.status === "failed")
    return {
      status: "failed",
      error: state.error,
      discardStage: state.stageHash ? stageActions?.discard : undefined,
      unstageMissingRecords: state.refsMissingInWorkspace?.length
        ? stageActions?.unstageMissingRecords
        : undefined,
    };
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
        ...(state.stage ? describeConflicts(schema, state.stage, record) : []),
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

type FieldKeysByRecordType = Partial<Record<string, readonly FieldKey[]>>;

export type TransactionEditorProps = TransactionEditorOptions &
  FieldsetEditorOptions & { fields?: FieldKeysByRecordType };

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
  const form = useRef<HTMLFormElement>(null);
  const focusIndexAfterDiscard = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (focusIndexAfterDiscard.current === null) return;
    const sections = form.current?.querySelectorAll<HTMLElement>(
      '[data-slot="binder-transaction-record"]',
    );
    const next = sections?.[focusIndexAfterDiscard.current] ?? sections?.[0];
    next?.focus();
    focusIndexAfterDiscard.current = null;
  });

  if (editor.status === "loading")
    return (
      <p role="status" data-slot="binder-transaction-status">
        Loading…
      </p>
    );
  if (editor.status === "failed") {
    const { error, discardStage, unstageMissingRecords } = editor;
    if (discardStage)
      return (
        <FailedStage
          message={describeError(error)}
          onUnstageMissing={
            unstageMissingRecords && (() => void unstageMissingRecords())
          }
          onDiscard={() => void discardStage()}
        />
      );
    return (
      <p role="alert" data-slot="binder-transaction-error">
        {describeError(error)}
      </p>
    );
  }
  if (editor.status === "discarded")
    return (
      <p role="status" data-slot="binder-transaction-status">
        The stage was discarded. The workspace did not change.
      </p>
    );

  const { schema, records, status, error, stage } = editor;
  const isSaved = status === "saved";
  const configs = stage?.configs ?? [];
  const hasFooter = stage || editor.canSave || status !== "editing" || error;
  const actions = countActions(schema, records);
  return (
    <form
      ref={form}
      data-slot="binder-transaction"
      aria-label="Changes"
      // Enter in a text field must not save the whole transaction.
      onSubmit={(event) => event.preventDefault()}
    >
      {stage && !isSaved && (
        <p data-slot="binder-transaction-summary">
          Staged by {stage.author}
          {(status === "editing" || status === "saving") && ", not applied"}
          {actions && `: ${actions}`}
        </p>
      )}
      {!stage && records.length > 1 && !isSaved && (
        <p data-slot="binder-transaction-summary">Saved together: {actions}</p>
      )}
      {stage && configs.length > 0 && (
        <StagedConfigs
          configs={configs}
          isLocked={status === "saving" || status === "unconfirmed"}
          onRemove={
            isSaved || status === "unknown"
              ? undefined
              : (index) => {
                  focusIndexAfterDiscard.current = index;
                  stage.removeConfig(configs[index]!.ref);
                }
          }
        />
      )}
      <div data-slot="binder-transaction-records">
        {records.map((record, index) => (
          <TransactionRecordEditor
            key={`${stage?.revision ?? 0}-${record.id}`}
            record={record}
            status={status}
            schema={schema}
            onChange={(next) => editor.change(record.id, next)}
            onDiscard={
              stage || records.length > 1
                ? () => {
                    focusIndexAfterDiscard.current = configs.length + index;
                    editor.discard(record.id);
                  }
                : undefined
            }
            discardLabel={stage && "Remove from stage"}
            fields={fields?.[record.draft.type]}
            search={editor.search}
            editors={editors}
            fieldEditors={fieldEditors}
            getRecordHref={getRecordHref}
            recordItems={recordItems}
            relationLayouts={relationLayouts}
          />
        ))}
      </div>
      {error && (
        <p role="alert" data-slot="binder-transaction-error">
          {error}
        </p>
      )}
      {editor.warnings.length > 0 && (
        <div role="alert" data-slot="binder-transaction-warnings">
          <p>{`${stage ? "Applied" : "Saved"}, but a step after it failed:`}</p>
          <ul>
            {editor.warnings.map((warning, index) => (
              <li key={index}>
                {describeError(warning)}
                {warning.suggestion && <div>{warning.suggestion}</div>}
              </li>
            ))}
          </ul>
        </div>
      )}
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
    </form>
  );
};
