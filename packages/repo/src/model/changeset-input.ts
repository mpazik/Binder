import { z } from "zod";
import {
  assertFailed,
  isObjTuple,
  objEntries,
  type ObjTuple,
  objTupleKey,
  objTupleToTuple,
  omit,
} from "@binder/utils";
import { canHaveAttributes, isAttributedValue } from "./attributed-value.ts";
import type { EntityRef, EntityRefInput } from "./entity.ts";
import { type FieldKey, type Fieldset, type FieldValue } from "./field.ts";
import { getMultiValueDelimiter, splitByDelimiter } from "./text-format.ts";
import { coerceFieldValue, type FieldDefs } from "./value-coercion.ts";
import type { NamespaceEditable, NamespaceSchema } from "./namespace.ts";
import {
  compactValueChange,
  type FieldChangeset,
  isListMutation,
  isPatchMutation,
  isValueChange,
  type ListMutation,
  type ValueChange,
  type ValueChangeDiff,
} from "./changeset.ts";
import type { OptionDef } from "./data-type.ts";
import type { FieldDef } from "./schema.ts";
import type { TextDiffOp } from "./text-diff.ts";

export type ListMutationInputValue = FieldValue | ObjTuple<string, Fieldset>;

export type ListPositionInput = number | "last";

export type ListMutationInputInsert = [
  kind: "insert",
  value: ListMutationInputValue,
  position?: ListPositionInput,
];
export type ListMutationInputRemove = [
  kind: "remove",
  value: ListMutationInputValue,
  position?: ListPositionInput,
];
export type ListMutationInputPatch = [
  kind: "patch",
  value: FieldValue,
  attrs: Fieldset,
  position?: ListPositionInput,
];

export type ListMutationInput =
  ListMutationInputInsert | ListMutationInputRemove | ListMutationInputPatch;

/**
 * Diff-encoded text change for richtext fields configured with
 * `changeType: "diff"`. The processor stores it verbatim as a
 * `ValueChangeDiff`, and `transactionToInput` round-trips it back to this
 * form so callers that consume transactions as input see the same shape.
 */
export type FieldChangeInputDiff = [kind: "diff", ops: TextDiffOp[]];

export const isListMutationInput = (
  input: FieldChangeInput,
): input is ListMutationInput => isListMutation(input);

export const isListMutationInputArray = (
  input: FieldChangeInput,
): input is ListMutationInput[] =>
  Array.isArray(input) &&
  input.length > 0 &&
  input.every(
    (item) =>
      item !== undefined &&
      isListMutationInput(item as unknown as FieldChangeInput),
  );

export const getMutationInputs = (
  value: FieldChangeInput,
  fieldDef?: Pick<FieldDef, "dataType" | "attributes" | "allowMultiple">,
): ListMutationInput[] | undefined => {
  if (fieldDef && !fieldDef.allowMultiple) {
    const isAttributePatch =
      canHaveAttributes(fieldDef) &&
      isListMutationInput(value) &&
      value[0] === "patch";
    return isAttributePatch ? [value] : undefined;
  }
  if (isListMutationInputArray(value)) return value;
  return isListMutationInput(value) ? [value] : undefined;
};

export const isDiffInput = (
  input: FieldChangeInput,
): input is FieldChangeInputDiff =>
  Array.isArray(input) &&
  input.length === 2 &&
  input[0] === "diff" &&
  Array.isArray(input[1]) &&
  input[1].every(Array.isArray);

export type FieldChangeInput =
  FieldValue | ListMutationInput | ListMutationInput[] | FieldChangeInputDiff;
export type FieldChangesetInput = Record<FieldKey, FieldChangeInput>;
// Input is not validated yet, so its references and types are plain values.
type EntityRefFields =
  { $ref: EntityRefInput } | { uid: string } | { key: string };
export type EntityUpdate<N extends NamespaceEditable> = FieldChangesetInput &
  EntityRefFields;
export type EntityCreate<N extends NamespaceEditable> = FieldChangesetInput & {
  type: string;
  key?: string;
};
export type EntityDelete<N extends NamespaceEditable> = EntityRefFields & {
  $delete: true;
};
export type EntityMutationInput<N extends NamespaceEditable> =
  EntityUpdate<N> | EntityCreate<N>;
export type EntityChangesetInput<N extends NamespaceEditable> =
  EntityMutationInput<N> | EntityDelete<N>;

export type ChangesetsInput<N extends NamespaceEditable = NamespaceEditable> =
  EntityChangesetInput<N>[];

export const changesetInputForNewEntity = <N extends NamespaceEditable>(
  entity: Fieldset,
): EntityChangesetInput<N> => omit(entity, ["id"]) as EntityChangesetInput<N>;

const hasRefField = (input: Record<string, unknown>): boolean =>
  ("$ref" in input || "uid" in input || "key" in input) && !("type" in input);

export const isEntityDelete = <N extends NamespaceEditable>(
  input: EntityChangesetInput<N>,
): input is EntityDelete<N> =>
  hasRefField(input) && "$delete" in input && input.$delete === true;

export const isEntityUpdate = <N extends NamespaceEditable>(
  input: EntityChangesetInput<N>,
): input is EntityUpdate<N> => hasRefField(input) && !isEntityDelete(input);

/**
 * True when the input carries `type`. Only creates name a `type`; updates and
 * deletes target an existing entity by ref and never restate it, so `type` is
 * the signal of create intent. The match may still resolve to an update when an
 * entity with the same key/uid already exists (upsert).
 */
export const isEntityCreate = <N extends NamespaceEditable>(
  input: EntityChangesetInput<N>,
): input is EntityCreate<N> => "type" in input;

/** Extract the entity ref from an update/delete input. Works before and after normalization. */
export const getEntityInputRef = <N extends NamespaceEditable>(
  input: EntityUpdate<N> | EntityDelete<N>,
): EntityRef => {
  const raw = input as Record<string, unknown>;
  return (raw.$ref ?? raw.uid ?? raw.key) as EntityRef;
};

export const getMutationInputRef = (value: ListMutationInputValue): string =>
  isObjTuple(value) ? objTupleKey(value) : (value as string);

const normalizeItemInputValue = (value: ListMutationInputValue): FieldValue =>
  isObjTuple(value) ? objTupleToTuple(value) : value;

export const normalizeInputValue = (value: FieldValue): FieldValue =>
  Array.isArray(value)
    ? value.map(normalizeItemInputValue)
    : normalizeItemInputValue(value);

/**
 * Convert an input value to its stored shape and read it as the type of the
 * field. Without a field definition the value only changes shape.
 */
export const normalizeFieldInputValue = (
  value: ListMutationInputValue,
  fieldDef?: Pick<FieldDef, "dataType" | "attributes" | "allowMultiple">,
  schema?: FieldDefs,
): FieldValue => {
  const input = value as FieldValue;
  if (!fieldDef) return normalizeInputValue(input);
  const isPair = !fieldDef.allowMultiple && isAttributedValue(input);
  return coerceFieldValue(
    fieldDef,
    fieldDef.dataType === "relation" && !isPair
      ? normalizeInputValue(input)
      : input,
    schema,
  );
};

export const normalizeListMutationInput = (
  input: ListMutationInput,
  fieldDef?: FieldDef,
  schema?: FieldDefs,
): ListMutation => {
  const itemDef = fieldDef && { ...fieldDef, allowMultiple: false };
  if (input[0] === "patch") {
    const [, value, attributes, position] = input;
    const patched = itemDef ? coerceFieldValue(itemDef, value) : value;
    const changes = normalizeFieldChangesetInput(attributes, schema);
    return position == null
      ? ["patch", patched, changes]
      : ["patch", patched, changes, position === "last" ? -1 : position];
  }

  const [kind, value, position] = input;
  const normalized = normalizeFieldInputValue(value, itemDef, schema);
  if (position === undefined || (kind === "insert" && position === "last"))
    return [kind, normalized];
  return [kind, normalized, position === "last" ? -1 : position];
};

export const normalizeFieldChangesetInput = (
  input: FieldChangesetInput,
  schema?: FieldDefs,
): FieldChangeset => {
  const result: FieldChangeset = {};
  for (const [key, value] of objEntries(input)) {
    const fieldDef = schema?.fields[key];
    const mutations = getMutationInputs(value, fieldDef);
    if (isDiffInput(value)) {
      result[key] = ["diff", value[1]] satisfies ValueChangeDiff;
    } else if (mutations) {
      const normalized = mutations.map((mutation) =>
        normalizeListMutationInput(mutation, fieldDef, schema),
      );
      const [first] = normalized;
      const isSingleValue = fieldDef && !fieldDef.allowMultiple;
      result[key] =
        isSingleValue && first && isPatchMutation(first)
          ? ["patch", first[2]]
          : ["seq", normalized];
    } else {
      result[key] = compactValueChange([
        "set",
        normalizeFieldInputValue(value as FieldValue, fieldDef, schema),
      ]);
    }
  }
  return result;
};

export type OptionDefInput = string | OptionDef;

export const normalizeOptionDef = (item: OptionDefInput): OptionDef =>
  typeof item === "string" ? { key: item } : item;

export const normalizeOptionSet = (options: OptionDefInput[]): OptionDef[] =>
  options.map(normalizeOptionDef);

const normalizeFieldValue = (
  fieldDef: FieldDef | undefined,
  value: FieldValue,
  schema: FieldDefs,
): FieldValue | ListMutation | ListMutation[] | FieldChangeInputDiff => {
  if (isDiffInput(value as unknown as FieldChangeInput)) {
    return value as unknown as FieldChangeInputDiff;
  }
  const mutations = getMutationInputs(value, fieldDef)?.map((mutation) =>
    normalizeListMutationInput(mutation, fieldDef, schema),
  );
  if (mutations)
    return isListMutationInputArray(value) ? mutations : mutations[0]!;
  if (fieldDef?.dataType === "optionSet" && Array.isArray(value)) {
    return normalizeOptionSet(value as OptionDefInput[]);
  }
  if (fieldDef?.dataType === "relation") {
    return normalizeFieldInputValue(value, fieldDef, schema);
  }
  const coerced = fieldDef ? coerceFieldValue(fieldDef, value, schema) : value;
  if (fieldDef?.allowMultiple && !Array.isArray(coerced)) {
    if (
      typeof coerced === "string" &&
      (fieldDef.dataType === "plaintext" || fieldDef.dataType === "richtext")
    ) {
      const delimiter = getMultiValueDelimiter(fieldDef);
      // Validation refuses the text, because the values need an array.
      if (!delimiter) return coerced;
      return splitByDelimiter(coerced, delimiter, fieldDef.sectionDepth).filter(
        (item) => item.length > 0,
      );
    }
    return [coerced];
  }
  return coerced;
};

/**
 * Collapse external `key`/`uid` ref aliases into the canonical `$ref` field.
 * - `{ uid, ... }` (no `type`) → `$ref = uid`, drop `uid`, keep `key` as data
 * - `{ key, ... }` (no `uid`, no `type`) → `$ref = key`, drop `key`
 * - `{ $ref, ... }` → pass through
 * - `{ $ref, key/uid }` → conflicting, `$ref` wins, `key`/`uid` kept as data
 */
const collapseRefAliases = <N extends NamespaceEditable>(
  input: EntityChangesetInput<N>,
): EntityChangesetInput<N> => {
  if ("$ref" in input || "type" in input) return input;
  const raw = input as Record<string, unknown>;
  if ("uid" in raw) {
    const { uid, ...rest } = raw;
    return { $ref: uid, ...rest } as EntityChangesetInput<N>;
  }
  if ("key" in raw) {
    const { key, ...rest } = raw;
    return { $ref: key, ...rest } as EntityChangesetInput<N>;
  }
  return input;
};

export const normalizeInput = <N extends NamespaceEditable>(
  input: EntityChangesetInput<N>,
  schema: NamespaceSchema<N>,
): EntityChangesetInput<N> => {
  const collapsed = collapseRefAliases(input);
  if (isEntityDelete(collapsed)) return collapsed;
  const normalized: EntityChangesetInput<N> = { ...collapsed };

  for (const [fieldKey, value] of objEntries(collapsed)) {
    if (fieldKey === "$ref" || fieldKey === "type" || value === undefined)
      continue;

    const fieldDef = schema.fields[fieldKey];
    normalized[fieldKey] = normalizeFieldValue(
      fieldDef,
      value as FieldValue,
      schema,
    ) as typeof value;
  }

  // `default` and `value` hold a value of the field being defined.
  const dataType = (collapsed as Record<string, unknown>)["dataType"];
  if (typeof dataType === "string") {
    for (const key of ["default", "value"]) {
      const held = (normalized as Record<string, FieldValue>)[key];
      if (held !== undefined)
        (normalized as Record<string, FieldValue>)[key] = coerceFieldValue(
          { dataType },
          held,
        );
    }
  }

  return normalized;
};

const valueChangeToInput = (change: ValueChange): FieldChangeInput => {
  if (change[0] === "set") return change[1];
  if (change[0] === "clear") return null;
  if (change[0] === "seq")
    return change[1].map((m: ListMutation) =>
      m[0] === "patch"
        ? ([
            m[0],
            m[1],
            changesetToInput(m[2]),
            ...m.slice(3),
          ] as ListMutationInput)
        : m,
    );
  if (change[0] === "patch")
    return ["patch", null, changesetToInput(change[1]) as Fieldset];
  if (change[0] === "diff") return ["diff", change[1]];
  assertFailed("Unknown change kind");
};

export const changesetToInput = (
  changeset: FieldChangeset,
): FieldChangesetInput => {
  const result: FieldChangesetInput = {};
  for (const [key, value] of objEntries(changeset)) {
    if (key === "id") continue;
    result[key] = isValueChange(value)
      ? valueChangeToInput(value)
      : (value as FieldChangeInput);
  }
  return result;
};

export const EntityCreateInputSchema = z
  .object({ type: z.string(), key: z.string().optional() })
  .passthrough()
  .transform((val) => val as EntityCreate<NamespaceEditable>);

export const EntityUpdateInputSchema = z
  .union([
    z.object({ $ref: z.string() }).passthrough(),
    z.object({ key: z.string() }).passthrough(),
    z.object({ uid: z.string() }).passthrough(),
  ])
  .transform((val) => val as EntityUpdate<NamespaceEditable>);

export const EntityDeleteInputSchema = z
  .union([
    z.object({ $ref: z.string(), $delete: z.literal(true) }).strict(),
    z.object({ key: z.string(), $delete: z.literal(true) }).strict(),
    z.object({ uid: z.string(), $delete: z.literal(true) }).strict(),
  ])
  .transform((val) => val as EntityDelete<NamespaceEditable>);
