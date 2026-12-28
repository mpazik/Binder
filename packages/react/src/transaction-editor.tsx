import {
  type ReactElement,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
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
  matchesFilters,
  type RecordSchema,
} from "@binder/repo/model";
import type {
  DataSource,
  PostSaveWarning,
  SavedTransaction,
  TransactionProposal,
} from "./data-source.ts";
import type { RecordSearch } from "./editor.ts";
import type { FieldsetEditorOptions } from "./fieldset-editor.tsx";
import {
  createRecordDraft,
  draftToInput,
  type FieldErrors,
  findLinkingFields,
  getDraftValues,
  type RecordDraft,
  replaceDraftRefs,
  validateDraft,
} from "./record-draft.ts";
import {
  describeError,
  type SaveAttempt,
  saveTransaction,
} from "./save-transaction.ts";
import { TransactionRecordEditor } from "./transaction-record-editor.tsx";
import { useLatest } from "./use-latest.ts";

export type TransactionRecord = {
  id: number;
  draft: RecordDraft;
  hasProposedValues: boolean;
  errors: FieldErrors;
  problems: string[];
};

export type TransactionStatus = "editing" | "saving" | "unconfirmed" | "saved";

type LoadedTransaction = {
  status: TransactionStatus;
  schema: RecordSchema;
  records: TransactionRecord[];
  discardedUids: FieldValue[];
  message: string;
  hasTriedToSave: boolean;
  unconfirmedAttempt?: SaveAttempt;
  warnings: PostSaveWarning[];
  error?: string;
};

type TransactionState =
  | { status: "loading" }
  | { status: "failed"; error: ErrorObject }
  | LoadedTransaction;

export type TransactionEditorState =
  | { status: "loading" }
  | { status: "failed"; error: ErrorObject }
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
      save: () => Promise<void>;
    };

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

const loadTransaction = async (
  source: DataSource,
  proposal: TransactionProposal,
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
    const input = base.data ? proposed : { ...proposed, uid };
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
    if (key) uidsByKey.set(key, uid);
  }
  return ok({
    status: "editing",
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
    })),
    discardedUids: [],
    message: proposal.message ?? "",
    hasTriedToSave: false,
    warnings: [],
  });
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
  { schema, discardedUids }: LoadedTransaction,
  draft: RecordDraft,
): FieldErrors => {
  const errors = validateDraft(schema, draft);
  if (draft.kind === "delete") return errors;
  // The repository stores a link by UID without a check that it exists.
  for (const key of findLinkingFields(schema, draft, discardedUids))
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

const getContent = ({ schema, records, message }: LoadedTransaction) => ({
  inputs: records.map(({ draft }) => draftToInput(schema, draft)),
  message,
});

/** After `unconfirmed`, only this editor can find out if the save arrived. */
export type UnsavedChanges = "edited" | "unconfirmed";

const getUnsavedChanges = (
  state: TransactionState,
  loadedContent: unknown,
): UnsavedChanges | null => {
  if (state.status === "saving" || state.status === "unconfirmed")
    return "unconfirmed";
  return state.status === "editing" &&
    !isEqual(getContent(state), loadedContent)
    ? "edited"
    : null;
};

export type TransactionEditorOptions = {
  dataSource: DataSource;
  /** The initial changes. To load another proposal, change the React key. */
  proposal: TransactionProposal;
  onSaved?: (saved: SavedTransaction) => void;
  /** Receives `null` when nothing is lost, also when the editor closes. */
  onUnsavedChange?: (unsaved: UnsavedChanges | null) => void;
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

export const useTransactionEditor = ({
  dataSource,
  proposal,
  onSaved,
  onUnsavedChange,
}: TransactionEditorOptions): TransactionEditorState => {
  const [state, setRenderedState] = useState<TransactionState>({
    status: "loading",
  });
  const initial = useRef({ dataSource, proposal });
  // Several calls can come before the next render. Each one must see the
  // result of the previous call, or a save could run twice.
  const latest = useRef(state);
  const loadedContent = useRef<unknown>(null);
  const reportUnsaved = useReportUnsaved(onUnsavedChange);
  const setState = (next: TransactionState) => {
    latest.current = next;
    setRenderedState(next);
    reportUnsaved(getUnsavedChanges(next, loadedContent.current));
  };

  // Loads once. A host that passes new objects on every render must not reset
  // the edits.
  useEffect(() => {
    let isCurrent = true;
    void loadTransaction(
      initial.current.dataSource,
      initial.current.proposal,
    ).then((result) => {
      if (!isCurrent) return;
      if (!isErr(result)) loadedContent.current = getContent(result.data);
      setState(
        isErr(result) ? { status: "failed", error: result.error } : result.data,
      );
    });
    return () => {
      isCurrent = false;
    };
  }, []);

  if (state.status === "loading" || state.status === "failed") return state;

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
    const { records, message, unconfirmedAttempt } = loaded;
    const isInvalid = records.some(
      ({ draft }) => Object.keys(getInvalidFields(loaded, draft)).length > 0,
    );
    if (isInvalid && !unconfirmedAttempt)
      return update({
        hasTriedToSave: true,
        error: "Nothing was saved. Correct the marked fields.",
      });

    update({ status: "saving", hasTriedToSave: true, error: undefined });
    const result = await saveTransaction(dataSource, {
      schema,
      records,
      message,
      tags: initial.current.proposal.tags,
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
    })),
    message: state.message,
    error: state.error,
    warnings: state.warnings,
    canSave:
      state.status === "unconfirmed" ||
      (state.status === "editing" &&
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
      edit(({ records, discardedUids }) => ({
        records: records.filter((record) => record.id !== id),
        discardedUids: [
          ...discardedUids,
          ...records.flatMap(({ id: recordId, draft }) =>
            recordId === id && draft.kind === "create"
              ? [draft.values.uid ?? null]
              : [],
          ),
        ],
      })),
    setMessage: (message) => edit(() => ({ message })),
    save,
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
  if (editor.status === "failed")
    return (
      <p role="alert" data-slot="binder-transaction-error">
        {describeError(editor.error)}
      </p>
    );

  const { schema, records, status, error } = editor;
  const isSaved = status === "saved";
  const hasFooter = editor.canSave || status !== "editing" || error;
  return (
    <form
      ref={form}
      data-slot="binder-transaction"
      aria-label="Changes"
      // Enter in a text field must not save the whole transaction.
      onSubmit={(event) => event.preventDefault()}
    >
      {records.length > 1 && !isSaved && (
        <p data-slot="binder-transaction-summary">
          Saved together: {countActions(schema, records)}
        </p>
      )}
      <div data-slot="binder-transaction-records">
        {records.map((record, index) => (
          <TransactionRecordEditor
            key={record.id}
            record={record}
            status={status}
            schema={schema}
            onChange={(next) => editor.change(record.id, next)}
            onDiscard={
              records.length > 1
                ? () => {
                    focusIndexAfterDiscard.current = index;
                    editor.discard(record.id);
                  }
                : undefined
            }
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
          <p>Saved, but a step after it failed:</p>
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
          {!isSaved && (
            <>
              <input
                data-slot="binder-transaction-message"
                aria-label="Message"
                placeholder="Describe the change (optional)"
                inert={status !== "editing"}
                value={editor.message}
                onChange={(event) => editor.setMessage(event.target.value)}
              />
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
            </>
          )}
          <span role="status" data-slot="binder-transaction-status">
            {isSaved && "Saved"}
          </span>
        </footer>
      )}
    </form>
  );
};
