import {
  applyChangeset,
  type EntityType,
  type FieldChangeset,
  type FieldDef,
  type FieldKey,
  type Fieldset,
  type FieldValue,
  getTypeFieldKey,
  inverseChangeset,
  isClearChange,
  isSetChange,
  normalizeValueChange,
  type RecordSchema,
  type ValueChange,
} from "@binder/repo/model";
import { toMatch } from "./linked-record.ts";
import {
  getNameFieldKey,
  isSameValue,
  type RecordDraft,
} from "./record-draft.ts";

export type CommittedField = { field: FieldDef } & (
  { change: ValueChange } | { value: FieldValue }
);

export type CommittedRecord = {
  ref: string;
  kind: RecordDraft["kind"];
  type?: string;
  name: string;
  rename?: { field: FieldDef; stored: FieldValue | undefined };
  fields: CommittedField[];
};

const hiddenKeys = ["id", "uid", "type", "txIds"];

export const getFieldOrPlain = (
  schema: RecordSchema,
  key: FieldKey,
  allowMultiple = false,
): FieldDef =>
  (schema.fields[key] as FieldDef | undefined) ??
  ({ key, name: key, dataType: "plaintext", allowMultiple } as FieldDef);

const getKind = (changeset: FieldChangeset): RecordDraft["kind"] => {
  if (!("uid" in changeset)) return "update";
  return isClearChange(normalizeValueChange(changeset.uid!))
    ? "delete"
    : "create";
};

const isUnchanged = (change: ValueChange): boolean =>
  isSetChange(change) && isSameValue(change[1], change[2]);

const getNewValues = (changeset: FieldChangeset): Fieldset =>
  Object.fromEntries(
    Object.entries(changeset).flatMap(([key, value]) => {
      const change = normalizeValueChange(value);
      if (isClearChange(change)) return [[key, null]];
      return isSetChange(change) ? [[key, change[1]]] : [];
    }),
  );

const sortAsInType = (
  schema: RecordSchema,
  type: string | undefined,
  keys: FieldKey[],
): FieldKey[] => {
  const typeKeys: FieldKey[] = (
    schema.types[type as EntityType]?.fields ?? []
  ).map((ref) => getTypeFieldKey(ref));
  const getIndex = (key: FieldKey) =>
    typeKeys.includes(key) ? typeKeys.indexOf(key) : typeKeys.length;
  return keys.toSorted((a, b) => getIndex(a) - getIndex(b));
};

export const describeCommittedRecord = (
  schema: RecordSchema,
  ref: string,
  changeset: FieldChangeset,
  current?: Fieldset,
): CommittedRecord => {
  const kind = getKind(changeset);
  if (kind !== "update") {
    const values = applyChangeset(
      {},
      kind === "delete" ? inverseChangeset(changeset) : changeset,
    );
    const type = String(values.type);
    const nameKey = getNameFieldKey(schema, type as EntityType);
    const keys = Object.keys(values).filter(
      (key) =>
        !hiddenKeys.includes(key) &&
        key !== nameKey &&
        !isSameValue(values[key], null),
    );
    return {
      ref,
      kind,
      type,
      name: toMatch(values).label,
      fields: sortAsInType(schema, type, keys).map((key) => ({
        field: getFieldOrPlain(schema, key, Array.isArray(values[key])),
        value: values[key]!,
      })),
    };
  }

  const type = current && String(current.type);
  const nameKey =
    (type && getNameFieldKey(schema, type as EntityType)) ??
    ["title", "name"].find((key) => key in changeset);
  const changes = Object.entries(changeset).flatMap(([key, value]) => {
    const change = normalizeValueChange(value);
    return isUnchanged(change) ? [] : [[key, change] as const];
  });
  const changesByKey = new Map<FieldKey, ValueChange>(changes);
  const nameChange = nameKey ? changesByKey.get(nameKey) : undefined;
  const isRenamed =
    nameKey !== undefined &&
    nameChange !== undefined &&
    (isSetChange(nameChange) || isClearChange(nameChange));
  const keys = [...changesByKey.keys()].filter(
    (key) => !isRenamed || key !== nameKey,
  );
  return {
    ref,
    kind,
    type,
    name: toMatch({ uid: ref, ...current, ...getNewValues(changeset) }).label,
    rename: isRenamed
      ? {
          field: getFieldOrPlain(schema, nameKey),
          stored: isClearChange(nameChange) ? nameChange[1] : nameChange[2],
        }
      : undefined,
    fields: sortAsInType(schema, type, keys).map((key) => {
      const change = changesByKey.get(key)!;
      const isList = change.some((it) => Array.isArray(it));
      return { field: getFieldOrPlain(schema, key, isList), change };
    }),
  };
};
