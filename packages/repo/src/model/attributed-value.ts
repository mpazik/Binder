import { filterObjectValues, isEqual } from "@binder/utils";
import type { Fieldset, FieldValue } from "./field.ts";
import type { FieldDef } from "./schema.ts";

export type AttributedValue = [value: FieldValue, attributes: Fieldset];

export const isPlainObject = (value: unknown): value is Fieldset =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const isAttributedValue = (
  singleValueOrListItem: unknown,
): singleValueOrListItem is AttributedValue =>
  Array.isArray(singleValueOrListItem) &&
  singleValueOrListItem.length === 2 &&
  isPlainObject(singleValueOrListItem[1]);

export const getDeclaredAttributes = ({
  attributes,
}: Pick<FieldDef, "attributes">): string[] =>
  (attributes ?? []).map((attribute) => String(stripAttributes(attribute)));

export const canHaveAttributes = ({
  dataType,
  attributes,
}: Pick<FieldDef, "dataType" | "attributes">): boolean =>
  dataType === "relation" ||
  (attributes !== undefined && attributes.length > 0);

export const stripAttributes = (value: FieldValue): FieldValue =>
  isAttributedValue(value) ? value[0] : value;

const dataTypesWithPairLikeValues = new Set(["json", "optionSet"]);

/**
 * True when the field can hold stored attributes. A value keeps its attributes
 * when the field stops declaring them, so this does not check `attributes`.
 */
export const canHoldStoredAttributes = ({
  dataType,
}: Pick<FieldDef, "dataType">): boolean =>
  !dataTypesWithPairLikeValues.has(dataType);

export const stripFieldAttributes = (
  fieldDef: Pick<FieldDef, "dataType" | "allowMultiple">,
  value: FieldValue,
): FieldValue => {
  if (!canHoldStoredAttributes(fieldDef)) return value;
  return fieldDef.allowMultiple && Array.isArray(value)
    ? (value as FieldValue[]).map(stripAttributes)
    : stripAttributes(value);
};

export const getAttributes = (value: FieldValue): Fieldset =>
  isAttributedValue(value) ? value[1] : {};

export const withAttributes = (
  value: FieldValue,
  attributes: Fieldset,
): FieldValue => {
  const existing = filterObjectValues<FieldValue, Fieldset>(
    attributes,
    (attribute) => attribute !== null && attribute !== undefined,
  );
  return Object.keys(existing).length > 0 ? [value, existing] : value;
};

export const hasSameUnderlyingValue = (a: FieldValue, b: FieldValue): boolean =>
  isEqual(stripAttributes(a), stripAttributes(b));

/**
 * Gives the items of an edited list the attributes that they had before. Text
 * and most editors show only the underlying values, so their result has no
 * attributes. Equal values keep their order from both ends of the list.
 */
const restoreItemAttributes = (
  items: readonly FieldValue[],
  previous: readonly FieldValue[],
): FieldValue[] => {
  const result = [...items];
  const shared = Math.min(items.length, previous.length);
  const isSame = (index: number, previousIndex: number) =>
    hasSameUnderlyingValue(items[index]!, previous[previousIndex]!);

  let start = 0;
  while (start < shared && isSame(start, start)) {
    result[start] = previous[start]!;
    start++;
  }
  let end = 0;
  while (
    end < shared - start &&
    isSame(items.length - 1 - end, previous.length - 1 - end)
  ) {
    result[items.length - 1 - end] = previous[previous.length - 1 - end]!;
    end++;
  }

  const moved = previous.slice(start, previous.length - end);
  for (let index = start; index < items.length - end; index++) {
    const match = moved.findIndex((it) =>
      hasSameUnderlyingValue(it, items[index]!),
    );
    if (match !== -1) result[index] = moved.splice(match, 1)[0]!;
  }
  return result;
};

export const restoreAttributes = (
  { allowMultiple }: Pick<FieldDef, "allowMultiple">,
  value: FieldValue,
  previous: FieldValue | undefined,
): FieldValue => {
  if (previous === null || previous === undefined) return value;
  if (allowMultiple)
    return Array.isArray(value) && Array.isArray(previous)
      ? restoreItemAttributes(value, previous)
      : value;
  return isEqual(value, stripAttributes(previous)) ? previous : value;
};
