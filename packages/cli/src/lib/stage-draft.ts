import * as YAML from "yaml";
import {
  type ChangesetsInput,
  type ChangesetValidationError,
  type EntityRef,
  type EntityRefInput,
  type FieldChangeInput,
  type FieldChangeset,
  type FieldKey,
  type Fieldset,
  type FieldValue,
  getRelationRef,
  isAttributedValue,
  isClearChange,
  isDiffInput,
  isEntityCreate,
  isEntityDelete,
  isListMutationInput,
  isListMutationInputArray,
  isSetChange,
  type KnowledgeGraph,
  type NamespaceEditable,
  normalizeValueChange,
  type RecordSchema,
  type Transaction,
  type TransactionInput,
  TransactionInputSchema,
} from "@binder/repo";
import {
  err,
  fail,
  filterObjectValues,
  isEqual,
  isErr,
  ok,
  omit,
  type Result,
  type ResultAsync,
  wrapError,
} from "@binder/utils";
import { z } from "zod";
import { parseYaml } from "../utils/parse.ts";

export type StageDraft = TransactionInput & {
  /**
   * The workspace values that the draft replaces, by record uid. A difference
   * from the current workspace means that someone else changed the field.
   * A deleted record has all its values here.
   */
  base?: Record<string, Fieldset>;
};

/** Without an author, the draft keeps its own. */
export type StageEdit = Omit<TransactionInput, "author"> & { author?: string };

type EntityInput = Record<string, FieldValue>;

type EntityState = {
  namespace: NamespaceEditable;
  uid: string;
  id: number;
  before: Fieldset | null;
  after: Fieldset | null;
};

type StageConflict = ChangesetValidationError & { uid: string };

const namespaces = ["config", "record"] as const;

const StageDraftSchema = TransactionInputSchema.extend({
  base: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
}).transform((draft) => draft as StageDraft);

export const parseDraft = (
  content: string,
  defaultAuthor: string,
): Result<StageDraft> => {
  const raw = parseYaml(content);
  if (isErr(raw)) return raw;
  if (typeof raw.data !== "object" || raw.data === null)
    return fail("invalid-stage-file", "Expected one transaction");
  const parsed = StageDraftSchema.safeParse({
    author: defaultAuthor,
    ...raw.data,
  });
  return parsed.success
    ? ok(parsed.data)
    : fail("invalid-stage-file", parsed.error.message);
};

export const serializeDraft = (draft: StageDraft): string =>
  YAML.stringify(draft, { lineWidth: 0, aliasDuplicateObjects: false });

export const draftToTransactionInput = (draft: StageDraft): TransactionInput =>
  omit(draft, ["base"]) as TransactionInput;

const getInputs = (
  transaction: Pick<TransactionInput, "records" | "configs">,
  namespace: NamespaceEditable,
): EntityInput[] =>
  ((namespace === "record" ? transaction.records : transaction.configs) ??
    []) as EntityInput[];

const isDelete = (input: EntityInput): boolean =>
  isEntityDelete(input as ChangesetsInput[number]);

const isCreate = (input: EntityInput): boolean =>
  isEntityCreate(input as ChangesetsInput[number]);

const getRef = (input: EntityInput): EntityRef | undefined =>
  (input.$ref ?? input.uid ?? input.key) as EntityRef | undefined;

const isEmptyValue = (value: FieldValue | undefined): boolean =>
  value === undefined ||
  value === null ||
  (Array.isArray(value) && value.length === 0);

const isSameValue = (
  a: FieldValue | undefined,
  b: FieldValue | undefined,
): boolean => (isEmptyValue(a) && isEmptyValue(b)) || isEqual(a, b);

const toEmptyValue = (value: FieldValue | undefined): FieldValue =>
  Array.isArray(value) ? [] : null;

const toList = (value: FieldValue | undefined): FieldValue[] =>
  isEmptyValue(value)
    ? []
    : Array.isArray(value) && !isAttributedValue(value)
      ? (value as FieldValue[])
      : [value as FieldValue];

const fetchValues = async (
  kg: KnowledgeGraph,
  namespace: NamespaceEditable,
  ref: EntityRefInput,
): ResultAsync<Fieldset | null> => {
  const result = await kg.fetchEntity(ref, undefined, namespace);
  if (isErr(result))
    return result.error.key === "entity-not-found" ? ok(null) : result;
  return ok(
    filterObjectValues(
      result.data,
      (value: FieldValue) => !isEmptyValue(value),
    ) as Fieldset,
  );
};

const changedFields = (
  before: Fieldset | null,
  after: Fieldset | null,
): FieldKey[] =>
  [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])]
    .filter((key) => key !== "id")
    .filter((key) => !isSameValue(before?.[key], after?.[key])) as FieldKey[];

const describeValue = (value: FieldValue | undefined): string => {
  const text = isEmptyValue(value) ? "nothing" : JSON.stringify(value);
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
};

const findConflicts = async (
  kg: KnowledgeGraph,
  draft: StageDraft,
): ResultAsync<StageConflict[]> => {
  const conflicts: StageConflict[] = [];
  for (const namespace of namespaces) {
    for (const [index, input] of getInputs(draft, namespace).entries()) {
      const ref = getRef(input);
      if (ref === undefined) continue;
      const current = await fetchValues(kg, namespace, ref);
      if (isErr(current)) return current;
      if (!current.data) continue;
      const values = current.data;
      const uid = values.uid as string;
      const base = draft.base?.[uid];
      const label = String(values.key ?? uid);
      const report = (field: string, message: string) =>
        conflicts.push({
          namespace,
          index,
          uid,
          field,
          message: `${label}: ${message}`,
        });

      if (isDelete(input)) {
        if (!base) continue;
        for (const field of changedFields(base, values))
          report(
            field,
            `the workspace now has ${describeValue(values[field])}, the stage deletes the record`,
          );
        continue;
      }
      // Only this module writes a new record together with its uid.
      const isCreatedElsewhere = isCreate(input) && "uid" in input;
      for (const [field, staged] of Object.entries(input)) {
        if (field === "$ref" || field === "uid") continue;
        const isChecked =
          isCreatedElsewhere || (base !== undefined && field in base);
        if (!isChecked) continue;
        if (isSameValue(values[field], base?.[field])) continue;
        if (isSameValue(values[field], staged)) continue;
        report(
          field,
          `the workspace now has ${describeValue(values[field])}, the stage has ${describeValue(staged)}`,
        );
      }
    }
  }
  return ok(conflicts);
};

export const previewDraft = async <T>(
  kg: KnowledgeGraph,
  draft: StageDraft,
  read: (transaction: Transaction) => ResultAsync<T>,
): ResultAsync<T> => {
  const isRead = { current: false };
  const result = await kg.preview(
    [draftToTransactionInput(draft)],
    async ([transaction]) => {
      isRead.current = true;
      return read(transaction!);
    },
  );
  if (!isErr(result) || isRead.current) return result;
  return wrapError(
    err(result.error.cause ?? result.error),
    "The staged transaction does not fit the workspace",
  );
};

export const checkDraft = (
  kg: KnowledgeGraph,
  draft: StageDraft,
): ResultAsync<Transaction> =>
  kg.preview([], async () => {
    const conflicts = await findConflicts(kg, draft);
    if (isErr(conflicts)) return conflicts;
    if (conflicts.data.length > 0)
      return fail(
        "stage-conflict",
        "The workspace changed fields that the stage also changes",
        {
          data: { errors: conflicts.data },
          suggestion:
            "Set each field again with --stage to the value you want to keep",
        },
      );
    return previewDraft(kg, draft, async (transaction) => ok(transaction));
  });

type TouchedEntity = Pick<EntityState, "namespace" | "uid" | "after">;

const getChangedUid = (changeset: FieldChangeset): string | undefined => {
  if (changeset.uid === undefined) return undefined;
  const change = normalizeValueChange(changeset.uid);
  return isSetChange(change) || isClearChange(change)
    ? (change[1] as string)
    : undefined;
};

/** Must run while the transactions are applied. */
const fetchTouched = async (
  kg: KnowledgeGraph,
  transactions: Transaction[],
): ResultAsync<Map<string, TouchedEntity>> => {
  const touched = new Map<string, TouchedEntity>();
  for (const { configs, records } of transactions) {
    for (const uid of Object.keys(records))
      touched.set(uid, { namespace: "record", uid, after: null });
    for (const [key, changeset] of Object.entries(configs)) {
      const entity = await fetchValues(kg, "config", key as EntityRef);
      if (isErr(entity)) return entity;
      const uid =
        getChangedUid(changeset) ?? (entity.data?.uid as string | undefined);
      // A later transaction deleted it, and that changeset has the uid.
      if (uid === undefined) continue;
      touched.set(uid, { namespace: "config", uid, after: null });
    }
  }
  for (const entity of touched.values()) {
    const after = await fetchValues(
      kg,
      entity.namespace,
      entity.uid as EntityRef,
    );
    if (isErr(after)) return after;
    entity.after = after.data;
  }
  return ok(touched);
};

const fetchFieldsSetToWholeValue = async (
  kg: KnowledgeGraph,
  edits: StageEdit[],
): ResultAsync<Set<string>> => {
  const settled = new Set<string>();
  for (const edit of edits) {
    for (const namespace of namespaces) {
      for (const input of getInputs(edit, namespace)) {
        const ref = getRef(input);
        if (ref === undefined || isDelete(input)) continue;
        const entity = await fetchValues(kg, namespace, ref);
        if (isErr(entity)) return entity;
        if (!entity.data) continue;
        for (const [field, value] of Object.entries(input)) {
          const change = value as FieldChangeInput;
          const isPartial =
            isListMutationInput(change) ||
            isListMutationInputArray(change) ||
            isDiffInput(change);
          if (!isPartial) settled.add(`${entity.data.uid}.${field}`);
        }
      }
    }
  }
  return ok(settled);
};

type RelationChange = {
  id: string;
  isNew: boolean;
  hasDerivableOrderAndAttributes: boolean;
  isList: boolean;
  changedLinks: { otherEndChangeIds: string[]; isRecordDeleted: boolean }[];
};

/**
 * Follows many-to-many links from one record to the next. Visiting neighbors in
 * turn makes `findDerivedFields` store every second record of a chain, so that
 * it states each link one time.
 */
const orderByLinks = (changes: RelationChange[]): RelationChange[] => {
  const byId = new Map(changes.map((change) => [change.id, change]));
  const starts = [...changes].sort(
    (a, b) =>
      Number(a.hasDerivableOrderAndAttributes) -
        Number(b.hasDerivableOrderAndAttributes) ||
      Number(a.isNew) - Number(b.isNew) ||
      a.changedLinks.length - b.changedLinks.length,
  );
  const ordered = new Set<RelationChange>();
  for (const start of starts) {
    const queue = [start];
    for (const change of queue) {
      if (ordered.has(change)) continue;
      ordered.add(change);
      if (!change.isList) continue;
      const neighborIds = change.changedLinks.flatMap(
        ({ otherEndChangeIds }) => otherEndChangeIds,
      );
      for (const id of neighborIds) {
        const next = byId.get(id);
        if (next) queue.push(next);
      }
    }
  }
  return [...ordered];
};

/**
 * Finds relation values that the repository derives from another staged change:
 * the other end of a link, and links to a deleted record. Input that states
 * both ends of a many-to-many link can lose links, and derived values would
 * report conflicts on records that the user did not edit.
 */
const findDerivedFields = (
  schema: RecordSchema,
  states: EntityState[],
): Set<string> => {
  const deletedUids = new Set(
    states.filter(({ after }) => after === null).map(({ uid }) => uid),
  );
  const changes = states
    .filter(({ namespace, after }) => namespace === "record" && after !== null)
    .flatMap((state) =>
      changedFields(state.before, state.after)
        .filter((field) => schema.fields[field]?.dataType === "relation")
        .map((field): RelationChange => {
          const inverseFields = Object.values(schema.fields)
            .filter((other) => other.inverseOf === field)
            .map((other) => other.key as string);
          const before = toList(state.before?.[field]);
          const after = toList(state.after?.[field]);
          const beforeRefs = before.map(getRelationRef);
          const afterRefs = after.map(getRelationRef);
          const added = after.filter(
            (value) => !beforeRefs.includes(getRelationRef(value)),
          );
          const removed = before.filter(
            (value) => !afterRefs.includes(getRelationRef(value)),
          );
          const derived = [
            ...before.filter((value) => !removed.includes(value)),
            ...added.map((value) => getRelationRef(value) as FieldValue),
          ];
          const toLink = (value: FieldValue, isRemoved: boolean) => {
            const ref = getRelationRef(value) ?? "";
            return {
              otherEndChangeIds: inverseFields.map(
                (inverse) => `${ref}.${inverse}`,
              ),
              isRecordDeleted: isRemoved && deletedUids.has(ref),
            };
          };
          return {
            id: `${state.uid}.${field}`,
            isNew: state.before === null,
            hasDerivableOrderAndAttributes: isEqual(after, derived),
            isList: schema.fields[field]?.allowMultiple === true,
            changedLinks: [
              ...added.map((value) => toLink(value, false)),
              ...removed.map((value) => toLink(value, true)),
            ],
          };
        }),
    );
  const kept = new Set(changes.map(({ id }) => id));
  for (const change of orderByLinks(changes)) {
    const { id, hasDerivableOrderAndAttributes, changedLinks } = change;
    const hasDerivableLinks = changedLinks.every(
      ({ otherEndChangeIds, isRecordDeleted }) =>
        isRecordDeleted ||
        otherEndChangeIds.some(
          (otherId) => otherId !== id && kept.has(otherId),
        ),
    );
    if (hasDerivableOrderAndAttributes && hasDerivableLinks) kept.delete(id);
  }
  return new Set(changes.map(({ id }) => id).filter((id) => !kept.has(id)));
};

const toEntityInput = (
  { uid, before, after }: EntityState,
  derived: Set<string>,
): EntityInput | null => {
  if (before && !after) return { $ref: uid, $delete: true };
  if (!after) return null;
  const fields = changedFields(before, after).filter(
    (field) => !derived.has(`${uid}.${field}`),
  );
  if (!before)
    return Object.fromEntries(fields.map((field) => [field, after[field]!]));
  if (fields.length === 0) return null;
  return {
    $ref: uid,
    ...Object.fromEntries(
      fields.map((field) => [
        field,
        after[field] ?? toEmptyValue(before[field]),
      ]),
    ),
  };
};

const toBase = (
  { uid, before }: EntityState,
  input: EntityInput,
  previous: StageDraft | null,
  openConflicts: StageConflict[],
): Fieldset | null => {
  if (!before) return null;
  const open = openConflicts.filter((conflict) => conflict.uid === uid);
  const previousBase = previous?.base?.[uid];
  if (isDelete(input))
    return open.length > 0 && previousBase
      ? previousBase
      : (omit(before, ["id"]) as Fieldset);
  return Object.fromEntries(
    Object.keys(input)
      .filter((field) => field !== "$ref")
      .map((field) => {
        const isOpen = open.some((conflict) => conflict.field === field);
        return [field, (isOpen ? previousBase : before)?.[field] ?? null];
      }),
  );
};

const mergeMetadata = (
  draft: StageDraft | null,
  edits: StageEdit[],
  defaultAuthor: string,
): TransactionInput => {
  const latest = (key: "author" | "source" | "channel") =>
    edits.map((edit) => edit[key]).findLast(Boolean) ?? draft?.[key];
  const message =
    edits
      .map((edit) => edit.message)
      .findLast((value) => value !== undefined) ?? draft?.message;
  const tags = [
    ...new Set([
      ...(draft?.tags ?? []),
      ...edits.flatMap((edit) => edit.tags ?? []),
    ]),
  ];
  const [source, channel] = [latest("source"), latest("channel")];
  return {
    author: latest("author") ?? defaultAuthor,
    ...(draft?.createdAt && { createdAt: draft.createdAt }),
    ...(message && { message }),
    ...(tags.length > 0 && { tags }),
    ...(source && { source }),
    ...(channel && { channel }),
  };
};

const findDifferences = (
  kg: KnowledgeGraph,
  draft: StageDraft,
  states: EntityState[],
  derived: Set<string>,
): ResultAsync<{ differs: boolean; clearedDefaults: Map<string, Fieldset> }> =>
  previewDraft(kg, draft, async (transaction) => {
    const touched = await fetchTouched(kg, [transaction]);
    if (isErr(touched)) return touched;
    const clearedDefaults = new Map<string, Fieldset>();
    const knownUids = new Set(states.map(({ uid }) => uid));
    let differs = [...touched.data.keys()].some((uid) => !knownUids.has(uid));

    for (const { namespace, uid, before, after } of states) {
      const actual = await fetchValues(kg, namespace, uid as EntityRef);
      if (isErr(actual)) return actual;
      if ((actual.data === null) !== (after === null)) differs = true;
      if (!actual.data || !after) continue;
      for (const field of changedFields(actual.data, after)) {
        const [got, want] = [toList(actual.data[field]), toList(after[field])];
        const isReordered =
          derived.has(`${uid}.${field}`) &&
          got.length === want.length &&
          got.every((item) => want.some((other) => isEqual(item, other)));
        if (isReordered) continue;
        differs = true;
        if (!before && isEmptyValue(after[field]))
          clearedDefaults.set(uid, {
            ...clearedDefaults.get(uid),
            [field]: toEmptyValue(actual.data[field]),
          });
      }
    }
    return ok({ differs, clearedDefaults });
  });

const buildDraft = (
  metadata: TransactionInput,
  previous: StageDraft | null,
  states: EntityState[],
  derived: Set<string>,
  openConflicts: StageConflict[],
): StageDraft => {
  const entries = states.flatMap((state) => {
    const input = toEntityInput(state, derived);
    return input ? [{ state, input }] : [];
  });
  const inputsOf = (namespace: NamespaceEditable) =>
    entries
      .filter(({ state }) => state.namespace === namespace)
      .map(({ input }) => input);
  const configs = inputsOf("config") as ChangesetsInput<"config">;
  const records = inputsOf("record") as ChangesetsInput<"record">;
  const base = Object.fromEntries(
    entries.flatMap(({ state, input }) => {
      const values = toBase(state, input, previous, openConflicts);
      return values ? [[state.uid, values]] : [];
    }),
  );
  return {
    ...metadata,
    ...(configs.length > 0 && { configs }),
    ...(records.length > 0 && { records }),
    ...(Object.keys(base).length > 0 && { base }),
  };
};

const addClearedDefaults = (
  draft: StageDraft,
  defaults: Map<string, Fieldset>,
): StageDraft => {
  const add = (input: EntityInput) => ({
    ...input,
    ...defaults.get(input.uid as string),
  });
  return {
    ...draft,
    ...(draft.configs && {
      configs: (draft.configs as EntityInput[]).map(
        add,
      ) as ChangesetsInput<"config">,
    }),
    ...(draft.records && {
      records: (draft.records as EntityInput[]).map(
        add,
      ) as ChangesetsInput<"record">,
    }),
  };
};

const splitRepeatedDeletes = async (
  kg: KnowledgeGraph,
  draft: StageDraft | null,
  edits: StageEdit[],
): ResultAsync<{ edits: StageEdit[]; repeatedUids: Set<string> }> => {
  const deletedRefs = new Set(
    namespaces.flatMap((namespace) =>
      draft ? getInputs(draft, namespace).filter(isDelete).map(getRef) : [],
    ),
  );
  const repeatedUids = new Set<string>();
  if (deletedRefs.size === 0) return ok({ edits, repeatedUids });

  const remaining: StageEdit[] = [];
  for (const edit of edits) {
    const kept: Record<NamespaceEditable, EntityInput[]> = {
      record: [],
      config: [],
    };
    for (const namespace of namespaces) {
      for (const input of getInputs(edit, namespace)) {
        const ref = getRef(input);
        const current =
          isDelete(input) && ref !== undefined
            ? await fetchValues(kg, namespace, ref)
            : ok(null);
        if (isErr(current)) return current;
        const uid = current.data?.uid as EntityRef | undefined;
        if (uid !== undefined && deletedRefs.has(uid))
          repeatedUids.add(uid as string);
        else kept[namespace].push(input);
      }
    }
    remaining.push({
      ...edit,
      records: kept.record as ChangesetsInput<"record">,
      configs: kept.config as ChangesetsInput<"config">,
    });
  }
  return ok({ edits: remaining, repeatedUids });
};

/**
 * Removes the staged changes of these records. The opposite edit cannot do
 * that: it keeps the links that a staged delete removed, and it fails when the
 * record is no longer in the workspace.
 */
export const unstageChanges = async (
  kg: KnowledgeGraph,
  draft: StageDraft,
  refs: EntityRefInput[],
  defaultAuthor: string,
): ResultAsync<StageDraft> => {
  const kept: Record<NamespaceEditable, EntityInput[]> = {
    config: getInputs(draft, "config"),
    record: getInputs(draft, "record"),
  };
  const deletedCreates: Record<NamespaceEditable, EntityInput[]> = {
    config: [],
    record: [],
  };
  const removedNames: string[] = [];
  for (const ref of refs) {
    let isFound = false;
    for (const namespace of namespaces) {
      const stored = await fetchValues(kg, namespace, ref);
      if (isErr(stored)) return stored;
      const aliases = [ref, stored.data?.uid, stored.data?.key].filter(
        (alias) => alias !== undefined,
      );
      const isMatch = (input: EntityInput) =>
        [input.$ref, input.uid, input.key].some(
          (value) => value !== undefined && aliases.includes(value),
        );
      const input = kept[namespace].find(isMatch);
      if (!input) continue;
      if (isFound)
        return fail(
          "stage-change-ambiguous",
          `The stage changes a record and a config record with the key '${ref}'. Use the UID`,
        );
      isFound = true;
      // Other staged records can link to a new record. Its delete clears them.
      if (isCreate(input) && !stored.data) {
        removedNames.push(`'${input.key ?? ref}'`);
        deletedCreates[namespace].push({
          $ref: getRef(input) as string,
          $delete: true,
        });
      } else kept[namespace] = kept[namespace].filter((it) => it !== input);
    }
    if (!isFound)
      return fail(
        "stage-change-not-found",
        `The stage has no changes of '${ref}'`,
      );
  }
  const reduced: StageDraft = {
    ...draft,
    configs: kept.config as ChangesetsInput<"config">,
    records: kept.record as ChangesetsInput<"record">,
  };
  const hasDeletes =
    deletedCreates.config.length + deletedCreates.record.length > 0;
  if (!hasDeletes) return ok(reduced);
  const edited = await editDraft(
    kg,
    reduced,
    [
      {
        configs: deletedCreates.config as ChangesetsInput<"config">,
        records: deletedCreates.record as ChangesetsInput<"record">,
      },
    ],
    defaultAuthor,
  );
  if (!isErr(edited)) return ok(edited.data.draft);
  if (edited.error.key !== "stage-edit-unsupported") return edited;
  return fail(
    "stage-edit-unsupported",
    `Other staged changes depend on ${removedNames.join(", ")}. Take them out of the stage too`,
  );
};

export type EditedDraft = {
  draft: StageDraft;
  editTransactions: Transaction[];
};

/**
 * Stores final values because `squashTransactions` does not keep lists,
 * deletes, and cleared defaults exact.
 */
export const editDraft = (
  kg: KnowledgeGraph,
  draft: StageDraft | null,
  requestedEdits: StageEdit[],
  defaultAuthor: string,
): ResultAsync<EditedDraft> =>
  kg.preview([], async () => {
    const conflicts = draft ? await findConflicts(kg, draft) : ok([]);
    if (isErr(conflicts)) return conflicts;
    const split = await splitRepeatedDeletes(kg, draft, requestedEdits);
    if (isErr(split)) return split;
    const { edits, repeatedUids } = split.data;
    const metadata = mergeMetadata(draft, edits, defaultAuthor);

    const edited = await previewDraft(
      kg,
      draft ?? metadata,
      async (draftTransaction) => {
        const result = await kg.preview(
          edits.map((edit) => ({ ...edit, author: metadata.author })),
          async (transactions) => {
            const touched = await fetchTouched(kg, [
              draftTransaction,
              ...transactions,
            ]);
            if (isErr(touched)) return touched;
            const settled = await fetchFieldsSetToWholeValue(kg, edits);
            if (isErr(settled)) return settled;
            const schema = await kg.getRecordSchema();
            if (isErr(schema)) return schema;
            return ok({
              touched: [...touched.data.values()],
              settled: settled.data,
              schema: schema.data,
              transactions,
            });
          },
        );
        const isOnlyEditInvalid =
          isErr(result) && edits.length === 1 && result.error.cause;
        return isOnlyEditInvalid ? err(isOnlyEditInvalid) : result;
      },
    );
    if (isErr(edited)) return edited;
    const { touched, settled, schema, transactions } = edited.data;

    const states: EntityState[] = [];
    for (const entity of touched) {
      const before = await fetchValues(
        kg,
        entity.namespace,
        entity.uid as EntityRef,
      );
      if (isErr(before)) return before;
      const id = (before.data ?? entity.after)?.id as number | undefined;
      states.push({ ...entity, before: before.data, id: id ?? 0 });
    }
    // New records get their ids in the order of the input, so this order keeps
    // the order in which they were added.
    states.sort((a, b) => a.id - b.id);

    const openConflicts = conflicts.data.filter(
      ({ uid, field }) =>
        !settled.has(`${uid}.${field}`) && !repeatedUids.has(uid),
    );
    const derived = findDerivedFields(schema, states);

    const verify = async (candidate: StageDraft) => {
      // The file is what a later command reads.
      const stored = parseDraft(serializeDraft(candidate), defaultAuthor);
      if (isErr(stored)) return stored;
      return findDifferences(kg, stored.data, states, derived);
    };
    let next = buildDraft(metadata, draft, states, derived, openConflicts);
    let verified = await verify(next);
    if (!isErr(verified) && verified.data.clearedDefaults.size > 0) {
      next = addClearedDefaults(next, verified.data.clearedDefaults);
      verified = await verify(next);
    }
    if (isErr(verified) || verified.data.differs)
      return fail(
        "stage-edit-unsupported",
        "One transaction cannot hold this edit together with the staged changes",
        {
          ...(isErr(verified) && {
            cause: verified.error.cause ?? verified.error,
          }),
          suggestion: "Apply the stage first, then make this edit",
        },
      );
    return ok({ draft: next, editTransactions: transactions });
  });
