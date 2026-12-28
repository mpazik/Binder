import { isErr } from "@binder/utils";
import {
  type FieldAttrDef,
  type FieldDef,
  type FieldValue,
  getOptionDefsForFieldRef,
  type RecordFieldDef,
} from "@binder/repo/model";
import { validateDataType } from "@binder/repo/validation";
import { INCOMPLETE_DATE } from "./text-editor.tsx";

// Editors keep text that they cannot read as the data type, so the validator
// would only report that a string is not a number or an object.
const describeNumber = (text: string, expected: string): string =>
  Number.isInteger(Number(text))
    ? `"${text}" is too large to store exactly`
    : `"${text}" is not ${expected}`;

const describeDate = (text: string): string | undefined =>
  text === INCOMPLETE_DATE
    ? "The date is incomplete or does not exist"
    : undefined;

const unreadText: Record<string, (text: string) => string | undefined> = {
  integer: (text) => describeNumber(text, "a whole number"),
  decimal: (text) => describeNumber(text, "a number"),
  query: () => "The text is not valid JSON",
  date: describeDate,
  datetime: describeDate,
};

export const validateField = (
  field: FieldDef,
  value: FieldValue | undefined,
  attrs?: FieldAttrDef,
): string[] => {
  if (value === null || value === undefined)
    return attrs?.required ? ["A value is required"] : [];

  const describeUnread = unreadText[field.dataType];
  if (describeUnread) {
    const items: readonly FieldValue[] = Array.isArray(value) ? value : [value];
    const problems = items
      .filter((item) => typeof item === "string")
      .map(describeUnread)
      .filter((problem) => problem !== undefined);
    if (problems.length > 0) return problems;
  }

  const result = validateDataType(
    "record",
    {
      ...field,
      options: getOptionDefsForFieldRef(field, attrs),
    } as RecordFieldDef,
    value,
  );
  return isErr(result) ? [result.error.message ?? "Invalid value"] : [];
};
