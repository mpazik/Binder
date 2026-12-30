import {
  fail,
  isEqual,
  isErr,
  mapObjectValues,
  ok,
  okVoid,
  type Result,
  tryCatch,
  wrapError,
} from "@binder/utils";
import {
  applyChange,
  coerceFieldAttrs,
  coerceFilters,
  type EntityChangesetInput,
  type EntityType,
  type FieldAttrDef,
  type FieldChangeInput,
  type FieldChangesetInput,
  type FieldDef,
  type FieldKey,
  type Fieldset,
  type FieldValue,
  getDisplayName,
  getMutationInputs,
  getRelationRef,
  getTypeFieldAttrs,
  getTypeFieldKey,
  isDiffInput,
  isEntityDelete,
  isPatchMutation,
  isRelationTuple,
  isStoredOnLinkedRecords,
  matchesFilters,
  normalizeInput,
  normalizeListMutationInput,
  patchMutationToChange,
  type RecordSchema,
  resolveValueChange,
  stripAttributes,
  stripFieldAttributes,
  type ValueChange,
} from "@binder/repo/model";
import { validateField } from "./validate-field.ts";

export type RecordDraft =
  | { kind: "create"; type: EntityType; values: Fieldset }
  | { kind: "update"; type: EntityType; base: Fieldset; values: Fieldset }
  | { kind: "delete"; type: EntityType; base: Fieldset };

export type FieldErrors = Record<FieldKey, string[]>;

export type DraftField = {
  field: FieldDef;
  attrs?: FieldAttrDef;
  value: FieldValue | undefined;
  isChanged: boolean;
  isReadOnly: boolean;
  /**
   * The UID of this stored record, for a list that Binder stores on the linked
   * records. `value` is then not the list. A search finds it.
   */
  relatedTo?: string;
};

const identityKeys = ["$ref", "id", "uid", "key", "type", "txIds"];

export const isSameValue = (
  a: FieldValue | undefined,
  b: FieldValue | undefined,
): boolean => {
  const toComparable = (value: FieldValue | undefined) =>
    value === undefined || (Array.isArray(value) && value.length === 0)
      ? null
      : value;
  return isEqual(toComparable(a), toComparable(b));
};

export const excludeItems = (
  items: readonly FieldValue[],
  excluded: readonly FieldValue[],
): FieldValue[] =>
  items.filter((item) => !excluded.some((it) => isSameValue(it, item)));

export const getDraftValues = (draft: RecordDraft): Fieldset =>
  draft.kind === "delete" ? draft.base : draft.values;

const isFieldChanged = (draft: RecordDraft, key: FieldKey): boolean => {
  if (draft.kind === "delete") return false;
  const base = draft.kind === "update" ? draft.base[key] : undefined;
  return !isSameValue(base, draft.values[key]);
};

export const getChangedKeys = (draft: RecordDraft): FieldKey[] =>
  Object.keys(getDraftValues(draft)).filter((key) =>
    isFieldChanged(draft, key),
  );

const getTypeFields = (
  schema: RecordSchema,
  type: EntityType,
): { field: FieldDef; attrs?: FieldAttrDef }[] =>
  (schema.types[type]?.fields ?? []).flatMap((ref) => {
    const field = schema.fields[getTypeFieldKey(ref)];
    if (!field) return [];
    const attrs = getTypeFieldAttrs(ref);
    return [{ field, attrs: attrs && coerceFieldAttrs(attrs, field) }];
  });

const matchesWhen = (
  schema: RecordSchema,
  { when }: FieldDef,
  draft: Pick<RecordDraft, "type">,
  values: Fieldset,
): boolean =>
  !when ||
  matchesFilters(
    coerceFilters(when, schema),
    { ...values, type: draft.type },
    schema,
  );

const readEdit = (
  schema: RecordSchema,
  key: FieldKey,
  current: FieldValue,
  written: FieldChangeInput,
): Result<ValueChange | null> | undefined => {
  if (isDiffInput(written)) return ok(written);
  const field: FieldDef | undefined = schema.fields[key];
  const mutations = getMutationInputs(written, field)?.map((mutation) =>
    normalizeListMutationInput(mutation, field, schema),
  );
  const first = mutations?.[0];
  if (!mutations || !first) return undefined;
  return !field?.allowMultiple && isPatchMutation(first)
    ? patchMutationToChange(current, first)
    : resolveValueChange(current, ["seq", mutations]);
};

const applyInput = (
  schema: RecordSchema,
  base: Fieldset,
  normalizedInput: FieldChangesetInput,
  writtenInput: FieldChangesetInput,
): Result<Fieldset> => {
  const values = { ...base };
  for (const [key, normalized] of Object.entries(normalizedInput)) {
    const current = base[key] ?? null;
    const written = writtenInput[key] ?? normalized;
    const edit = readEdit(schema, key, current, written);
    if (!edit) {
      values[key] = normalized as FieldValue;
      continue;
    }
    const applied = isErr(edit)
      ? edit
      : tryCatch(() => (edit.data ? applyChange(current, edit.data) : current));
    if (isErr(applied))
      return wrapError(
        applied,
        "proposal-does-not-fit",
        `The proposed change to "${key}" does not fit the stored value`,
      );
    values[key] = applied.data;
  }
  return ok(values);
};

const withDefaults = (
  schema: RecordSchema,
  type: EntityType,
  input: Fieldset,
): Fieldset => {
  const values = { ...input };
  const fields = getTypeFields(schema, type);
  const fieldsAfterTheirConditions = [
    ...fields.filter(({ field }) => !field.when),
    ...fields.filter(({ field }) => field.when),
  ];
  for (const { field, attrs } of fieldsAfterTheirConditions) {
    if (field.key in values) continue;
    const fieldDefault = matchesWhen(schema, field, { type }, values)
      ? field.default
      : undefined;
    const value = attrs?.value ?? attrs?.default ?? fieldDefault;
    if (value === undefined) continue;
    values[field.key] =
      field.allowMultiple && !Array.isArray(value) ? [value] : value;
  }
  return values;
};

const checkChange = (
  schema: RecordSchema,
  draft: RecordDraft,
  key: FieldKey,
): Result<void> => {
  if (key === "key" || key === "uid") return okVoid;
  const field = schema.fields[key];
  if (!field || identityKeys.includes(key))
    return fail("invalid-proposal", `The field "${key}" cannot be set`);
  if (draft.kind === "update") {
    if (isStoredOnLinkedRecords(schema, field))
      return fail(
        "invalid-proposal",
        `Change "${field.inverseOf}" on the linked records instead of "${key}"`,
      );
    if (field.immutable && isFieldChanged(draft, key))
      return fail("invalid-proposal", `The field "${key}" cannot be changed`);
    return okVoid;
  }
  const fixed = getTypeFields(schema, draft.type).find(
    (it) => it.field.key === key,
  )?.attrs?.value;
  const value = stripFieldAttributes(field, getDraftValues(draft)[key] ?? []);
  return fixed === undefined || isSameValue([fixed].flat(), [value].flat())
    ? okVoid
    : fail("invalid-proposal", `The field "${key}" has a fixed value`);
};

export const createRecordDraft = (
  schema: RecordSchema,
  recordInput: FieldChangesetInput,
  base?: Fieldset,
): Result<RecordDraft> => {
  const input = recordInput as EntityChangesetInput<"record">;
  const type = (base?.type ?? recordInput.type) as EntityType;
  if (!schema.types[type])
    return fail("invalid-record-type", `Unknown record type: ${type}`);
  if (recordInput.type !== undefined && recordInput.type !== type)
    return fail(
      "invalid-record-type",
      `The record "${String(base?.key ?? base?.uid)}" has the type ${type}, not ${String(recordInput.type)}`,
    );

  if (isEntityDelete(input))
    return base
      ? ok({ kind: "delete", type, base })
      : fail("entity-not-found", "The record to delete does not exist");

  // Normalization would turn a cleared list into a list with an empty value.
  const entries = Object.entries(recordInput).filter(
    ([, value]) => value !== undefined,
  );
  const cleared = entries.filter(([, value]) => value === null);
  const written = entries.filter(([, value]) => value !== null);
  const {
    $ref: _ref,
    type: _type,
    ...changes
  } = normalizeInput(
    Object.fromEntries(written) as EntityChangesetInput<"record">,
    schema,
  ) as FieldChangesetInput;
  const proposed = { ...changes, ...Object.fromEntries(cleared) };
  const values = applyInput(schema, base ?? {}, proposed, recordInput);
  if (isErr(values)) return values;

  const draft: RecordDraft = base
    ? { kind: "update", type, base, values: values.data }
    : {
        kind: "create",
        type,
        values: withDefaults(schema, type, values.data),
      };
  for (const key of Object.keys(proposed)) {
    const checked = checkChange(schema, draft, key);
    if (isErr(checked)) return checked;
  }
  return ok(draft);
};

export const setDraftValue = (
  schema: RecordSchema,
  draft: RecordDraft,
  key: FieldKey,
  value: FieldValue,
): RecordDraft => {
  if (draft.kind === "delete") return draft;
  const values = { ...draft.values, [key]: value };
  return {
    ...draft,
    values:
      draft.kind === "create"
        ? withDefaults(schema, draft.type, values)
        : values,
  };
};

export const findLinkingFields = (
  schema: RecordSchema,
  draft: RecordDraft,
  uids: readonly unknown[],
): FieldKey[] =>
  Object.entries(getDraftValues(draft))
    .filter(([key]) => schema.fields[key]?.dataType === "relation")
    .filter(([, value]) => {
      const links: readonly FieldValue[] =
        Array.isArray(value) && !isRelationTuple(value) ? value : [value];
      return links.some((link) => uids.includes(getRelationRef(link)));
    })
    .map(([key]) => key);

export const replaceDraftRefs = (
  schema: RecordSchema,
  draft: RecordDraft,
  refs: ReadonlyMap<unknown, string>,
): RecordDraft => {
  if (draft.kind === "delete") return draft;
  const replaceRef = (value: FieldValue): FieldValue =>
    isRelationTuple(value)
      ? [refs.get(value[0]) ?? value[0], value[1]]
      : (refs.get(value) ?? value);
  return {
    ...draft,
    values: mapObjectValues(draft.values, (value, key) => {
      if (schema.fields[key]?.dataType !== "relation") return value;
      return Array.isArray(value) && !isRelationTuple(value)
        ? value.map(replaceRef)
        : replaceRef(value);
    }),
  };
};

export const getNameFieldKey = (
  schema: RecordSchema,
  type: EntityType,
): FieldKey | undefined => {
  const keys = getTypeFields(schema, type).map(({ field }) => field.key);
  return (
    keys.find((key) => key === "title") ?? keys.find((key) => key === "name")
  );
};

export const getDraftFields = (
  schema: RecordSchema,
  draft: RecordDraft,
  addedKeys: readonly FieldKey[] = [],
): DraftField[] => {
  const values = getDraftValues(draft);
  const typeFields = getTypeFields(schema, draft.type).filter(
    ({ field }) => !identityKeys.includes(field.key),
  );
  const typeKeys = typeFields.map(({ field }) => field.key as string);
  const extraKeys = [
    ...Object.keys(values).filter((key) => !addedKeys.includes(key)),
    ...addedKeys,
  ];
  const extraFields = extraKeys.flatMap((key) => {
    const field = schema.fields[key];
    const isListed = typeKeys.includes(key) || identityKeys.includes(key);
    const isUsed =
      addedKeys.includes(key) ||
      !isSameValue(values[key], null) ||
      isFieldChanged(draft, key);
    const isShown =
      field &&
      !isListed &&
      isUsed &&
      (draft.kind === "create" || !isStoredOnLinkedRecords(schema, field));
    return isShown ? [{ field, attrs: undefined }] : [];
  });
  const keyField = schema.fields.key;
  const nameKey = getNameFieldKey(schema, draft.type);
  const storedUid =
    draft.kind !== "create" && draft.base.uid
      ? String(draft.base.uid)
      : undefined;

  return [
    ...typeFields.filter(({ field }) => field.key === nameKey),
    ...(keyField ? [{ field: keyField as FieldDef, attrs: undefined }] : []),
    ...typeFields.filter(({ field }) => field.key !== nameKey),
    ...extraFields,
  ]
    .filter(
      ({ field }) =>
        draft.kind === "create" ||
        storedUid ||
        !isStoredOnLinkedRecords(schema, field),
    )
    .map(({ field, attrs }) => {
      const relatedTo = isStoredOnLinkedRecords(schema, field)
        ? storedUid
        : undefined;
      return {
        field,
        attrs,
        value: values[field.key],
        isChanged: isFieldChanged(draft, field.key),
        isReadOnly:
          draft.kind === "delete" ||
          relatedTo !== undefined ||
          (draft.kind === "update" && field.immutable === true) ||
          attrs?.value !== undefined,
        relatedTo,
      };
    })
    .filter(
      ({ field, value, isChanged }) =>
        isChanged ||
        !isSameValue(value, null) ||
        matchesWhen(schema, field, draft, values),
    );
};

export const getAddableFields = (
  schema: RecordSchema,
  draft: RecordDraft,
  shownKeys: readonly FieldKey[],
): FieldDef[] =>
  Object.values(schema.fields as Record<FieldKey, FieldDef>)
    .filter(
      (field) =>
        !shownKeys.includes(field.key) &&
        !identityKeys.includes(field.key) &&
        !field.userReadonly &&
        (draft.kind === "create" ||
          (!field.immutable && !isStoredOnLinkedRecords(schema, field))) &&
        matchesWhen(schema, field, draft, getDraftValues(draft)),
    )
    .toSorted((a, b) => getDisplayName(a).localeCompare(getDisplayName(b)));

const isFieldProposed = (
  schema: RecordSchema,
  draft: RecordDraft,
  { field, value, isChanged }: DraftField,
): boolean => {
  if (draft.kind !== "create") return isChanged;
  const { [field.key]: _value, ...others } = draft.values;
  const defaults = withDefaults(schema, draft.type, others);
  return !isSameValue(value, defaults[field.key]);
};

export const pickFieldsInKeyOrder = <T extends { field: FieldDef }>(
  fields: T[],
  keys: readonly FieldKey[],
): T[] =>
  keys.flatMap((key) => fields.filter(({ field }) => field.key === key));

/** The user must not save a change without seeing it. */
export const pickFieldsAndAddChangedOrInvalid = (
  schema: RecordSchema,
  draft: RecordDraft,
  keys: readonly FieldKey[],
  errors: FieldErrors,
): DraftField[] => {
  const fields = getDraftFields(schema, draft);
  const added = fields.filter(
    (it) =>
      !keys.includes(it.field.key) &&
      (errors[it.field.key]?.length || isFieldProposed(schema, draft, it)),
  );
  return [...pickFieldsInKeyOrder(fields, keys), ...added];
};

export const validateDraft = (
  schema: RecordSchema,
  draft: RecordDraft,
): FieldErrors => {
  const errors: FieldErrors = {};
  if (draft.kind === "delete") return errors;

  // The repository checks the conditions of an update against its changes only.
  const checkedValues = Object.fromEntries(
    ["key", "uid", ...getChangedKeys(draft)].map((key) => [
      key,
      draft.values[key] ?? null,
    ]),
  );

  for (const it of getDraftFields(schema, draft)) {
    const { field, attrs, value, isChanged } = it;
    if (it.relatedTo) continue;
    const becameRequired =
      field.when !== undefined &&
      matchesWhen(schema, field, draft, checkedValues);
    if (draft.kind === "update" && !isChanged && !becameRequired) continue;

    const problems = validateField(field, value, attrs, schema);
    // Transaction input would read such a list as a change to the list.
    if (
      Array.isArray(value) &&
      field.allowMultiple &&
      getMutationInputs(value as FieldChangeInput, field)
    )
      problems.push(
        `A list cannot start with "${String([stripAttributes(value[0])].flat()[0])}"`,
      );
    if (problems.length > 0) errors[field.key] = problems;
  }
  return errors;
};

export const getInputValue = (
  schema: RecordSchema,
  key: FieldKey,
  value: FieldValue | undefined,
): FieldValue => {
  if (value !== null && value !== undefined) return value;
  // Binder reads null for such a list as a list with an empty value.
  const field = schema.fields[key];
  return field?.allowMultiple && field.dataType !== "relation" ? [] : null;
};

export const draftToInput = (
  schema: RecordSchema,
  draft: RecordDraft,
): EntityChangesetInput<"record"> | null => {
  if (draft.kind === "create") {
    const typeFields = getTypeFields(schema, draft.type);
    const isSent = (key: FieldKey, value: FieldValue): boolean => {
      const typeField = typeFields.find(({ field }) => field.key === key);
      // Binder sets fixed values itself.
      if (typeField?.attrs?.value !== undefined) return false;
      // Without a cleared default in the input, the default would return.
      const hasDefault =
        (typeField?.attrs?.default ?? typeField?.field.default) !== undefined;
      return value !== null || hasDefault;
    };
    return {
      ...Object.fromEntries(
        Object.entries(draft.values)
          .filter(([key, value]) => isSent(key, value))
          .map(([key, value]) => [key, getInputValue(schema, key, value)]),
      ),
      type: draft.type,
    } as EntityChangesetInput<"record">;
  }

  const ref = { $ref: draft.base.uid ?? draft.base.key };
  if (draft.kind === "delete")
    return { ...ref, $delete: true } as EntityChangesetInput<"record">;

  const changedKeys = getChangedKeys(draft);
  if (changedKeys.length === 0) return null;
  return {
    ...ref,
    ...Object.fromEntries(
      changedKeys.map((key) => [
        key,
        getInputValue(schema, key, draft.values[key]),
      ]),
    ),
  } as EntityChangesetInput<"record">;
};

export const rebaseDraft = (
  draft: RecordDraft,
  latest: Fieldset,
): { draft: RecordDraft; conflicts: FieldKey[] } => {
  if (draft.kind === "create") return { draft, conflicts: [] };
  const { base } = draft;
  if (draft.kind === "delete") {
    const keys = Object.keys({ ...base, ...latest });
    return {
      draft: { ...draft, base: latest },
      conflicts: keys.filter((key) => !isSameValue(base[key], latest[key])),
    };
  }

  const changedKeys = getChangedKeys(draft);
  const changes = Object.fromEntries(
    changedKeys.map((key) => [key, draft.values[key] ?? null]),
  );
  return {
    draft: { ...draft, base: latest, values: { ...latest, ...changes } },
    conflicts: changedKeys.filter(
      (key) =>
        !isSameValue(base[key], latest[key]) &&
        !isSameValue(draft.values[key], latest[key]),
    ),
  };
};
