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
  isErr,
  ok,
  okVoid,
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
  serializeFieldValue,
} from "@binder/repo/model";
import type { DataSource, TransactionProposal } from "./data-source.ts";
import type { RecordSearch } from "./editor.ts";
import type { FieldsetEditorOptions } from "./fieldset-editor.tsx";
import {
  createRecordDraft,
  draftToInput,
  type FieldErrors,
  findLinkingFields,
  getDraftFields,
  getDraftValues,
  rebaseDraft,
  type RecordDraft,
  replaceDraftRefs,
  validateDraft,
} from "./record-draft.ts";
import { TransactionRecordEditor } from "./transaction-record-editor.tsx";

export type TransactionRecord = {
  id: number;
  draft: RecordDraft;
  hasProposedValues: boolean;
  errors: FieldErrors;
  problems: string[];
};

type LoadedTransaction = {
  status: "editing" | "saving" | "saved";
  schema: RecordSchema;
  records: TransactionRecord[];
  discardedUids: FieldValue[];
  message: string;
  hasTriedToSave: boolean;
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
      canSave: boolean;
      search: RecordSearch;
      change: (id: number, draft: RecordDraft) => void;
      discard: (id: number) => void;
      setMessage: (message: string) => void;
      save: () => Promise<void>;
    };

const describeError = (error: ErrorObject): string =>
  error.message ?? error.key;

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
  const uidsByNewKey = new Map<unknown, string>();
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
    if (draft.data.kind === "create" && proposed.key)
      uidsByNewKey.set(proposed.key, uid);
  }
  return ok({
    status: "editing",
    schema: schema.data,
    records: drafts.map((draft, id) => ({
      id,
      draft: replaceDraftRefs(schema.data, draft, uidsByNewKey),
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

const getSaveProblems = (error: ErrorObject): SaveProblem[] => {
  const problems = (error.data as { errors?: unknown } | undefined)?.errors;
  return Array.isArray(problems) ? problems.filter(isSaveProblem) : [];
};

const addSaveProblems = (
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

export type TransactionEditorOptions = {
  dataSource: DataSource;
  /** The initial changes. To load another proposal, change the React key. */
  proposal: TransactionProposal;
  onSaved?: () => void;
};

export const useTransactionEditor = ({
  dataSource,
  proposal,
  onSaved,
}: TransactionEditorOptions): TransactionEditorState => {
  const [state, setRenderedState] = useState<TransactionState>({
    status: "loading",
  });
  const initial = useRef({ dataSource, proposal });
  // Several calls can come before the next render. Each one must see the
  // result of the previous call, or a save could run twice.
  const latest = useRef(state);
  const setState = (next: TransactionState) => {
    latest.current = next;
    setRenderedState(next);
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
    if (latest.current.status !== "editing") return;
    const loaded = latest.current;
    const { records, message } = loaded;
    const isInvalid = records.some(
      ({ draft }) => Object.keys(getInvalidFields(loaded, draft)).length > 0,
    );
    if (isInvalid)
      return update({
        hasTriedToSave: true,
        error: "Nothing was saved. Correct the marked fields.",
      });

    update({ status: "saving", hasTriedToSave: true, error: undefined });
    const stopSaving = (changes: Partial<LoadedTransaction>) =>
      update({ status: "editing", ...changes });
    const { tags } = initial.current.proposal;

    const refreshed = await refreshRecords(dataSource, schema, records);
    if (isErr(refreshed))
      return stopSaving({ error: describeError(refreshed.error) });
    const current = refreshed.data.records;
    if (refreshed.data.hasConflicts)
      return stopSaving({
        records: current,
        error: "Nothing was saved. Check the marked fields.",
      });

    const changed = current.flatMap(({ id, draft }) => {
      const input = draftToInput(schema, draft);
      return input ? [{ id, input }] : [];
    });
    // Someone else can have made the same changes.
    const isAlreadyDone = changed.length === 0;
    const result = isAlreadyDone
      ? okVoid
      : await dataSource.transact({
          records: changed.map(({ input }) => input),
          ...(message.trim() && { message: message.trim() }),
          ...(tags?.length && { tags }),
        });
    if (isErr(result)) {
      const problems = getSaveProblems(result.error);
      return stopSaving({
        records: current.map((record) =>
          addSaveProblems(
            schema,
            record,
            problems.filter(({ index }) => changed[index]?.id === record.id),
          ),
        ),
        error:
          problems.length > 0
            ? "Nothing was saved. Correct the marked fields."
            : describeError(result.error),
      });
    }
    update({ status: "saved", records: current, error: undefined });
    onSaved?.();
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
    canSave:
      state.status === "editing" &&
      state.records.some(({ draft }) => draftToInput(schema, draft) !== null),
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

type FieldKeysByRecordType = Partial<Record<string, readonly FieldKey[]>>;

export type TransactionEditorProps = TransactionEditorOptions &
  FieldsetEditorOptions & { fields?: FieldKeysByRecordType };

export const TransactionEditor = ({
  editors,
  fieldEditors,
  getRecordHref,
  fields,
  ...options
}: TransactionEditorProps): ReactElement => {
  const editor = useTransactionEditor(options);
  const form = useRef<HTMLFormElement>(null);
  const focusIndexAfterDiscard = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (focusIndexAfterDiscard.current === null) return;
    const sections = form.current?.querySelectorAll<HTMLElement>(
      '[data-slot="transaction-record"]',
    );
    const next = sections?.[focusIndexAfterDiscard.current] ?? sections?.[0];
    next?.focus();
    focusIndexAfterDiscard.current = null;
  });

  if (editor.status === "loading")
    return (
      <p role="status" data-slot="transaction-status">
        Loading…
      </p>
    );
  if (editor.status === "failed")
    return (
      <p role="alert" data-slot="transaction-error">
        {describeError(editor.error)}
      </p>
    );

  const { schema, records, status, error } = editor;
  const isSaving = status === "saving";
  const isSaved = status === "saved";
  const hasFooter = editor.canSave || status !== "editing" || error;
  return (
    <form
      ref={form}
      data-slot="transaction"
      aria-label="Changes"
      // Enter in a text field must not save the whole transaction.
      onSubmit={(event) => event.preventDefault()}
    >
      {records.length > 1 && !isSaved && (
        <p data-slot="transaction-summary">
          Saved together: {countActions(schema, records)}
        </p>
      )}
      <div data-slot="transaction-records">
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
          />
        ))}
      </div>
      {error && (
        <p role="alert" data-slot="transaction-error">
          {error}
        </p>
      )}
      {hasFooter && (
        <footer data-slot="transaction-footer">
          {!isSaved && (
            <>
              <input
                data-slot="transaction-message"
                aria-label="Message"
                placeholder="Describe the change (optional)"
                inert={isSaving}
                value={editor.message}
                onChange={(event) => editor.setMessage(event.target.value)}
              />
              <button
                type="button"
                data-slot="save"
                // A disabled button would lose the focus during a save.
                aria-disabled={!editor.canSave}
                onClick={() => {
                  if (editor.canSave) void editor.save();
                }}
              >
                {isSaving
                  ? "Saving…"
                  : records.length > 1
                    ? "Save all"
                    : "Save"}
              </button>
            </>
          )}
          <span role="status" data-slot="transaction-status">
            {isSaved && "Saved"}
          </span>
        </footer>
      )}
    </form>
  );
};
