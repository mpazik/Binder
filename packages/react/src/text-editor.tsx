import type { ReactElement } from "react";
import { isErr, parseJson } from "@binder/utils";
import {
  coerceFieldValue,
  type FieldDataTypeDefs,
  type FieldDef,
  type FieldValue,
  isMultilineFormat,
  periodFormats,
  recordDataTypes,
} from "@binder/repo/model";
import { type FieldEditorProps, getControlProps } from "./editor.ts";
import { useUnderlyingValue, useView } from "./view.ts";

export type TextInputKind = "text" | "textarea" | "date" | "datetime-local";
type TextView = { text: string; input: TextInputKind; isIncomplete?: boolean };

/** Stands for a date that a native control shows but does not report. */
export const INCOMPLETE_DATE = "Incomplete date";

const dataTypes: FieldDataTypeDefs = recordDataTypes;

const isEditedAsJson = ({ dataType }: FieldDef): boolean =>
  dataType !== "uid" && dataTypes[dataType]?.valueKind === undefined;

export const isCalendarDate = (value: string): boolean => {
  const date = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
};

export const isCalendarTimestamp = (value: string): boolean => {
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString() === value;
};

const toLocalDateTime = (timestamp: string): string | undefined => {
  if (!isCalendarTimestamp(timestamp)) return undefined;
  const date = new Date(timestamp);
  const local = new Date(
    date.getTime() - date.getTimezoneOffset() * 60_000,
  ).toISOString();
  const hasFourDigitYear = /^\d{4}-/.test(local);
  return hasFourDigitYear ? local.replace(/(:00)?(\.000)?Z$/, "") : undefined;
};

const toTimestamp = (localDateTime: string): string => {
  const date = new Date(localDateTime);
  return Number.isNaN(date.getTime()) ? localDateTime : date.toISOString();
};

const formatText = (field: FieldDef, value: FieldValue): TextView => {
  const text =
    value === null
      ? ""
      : typeof value === "object"
        ? JSON.stringify(value, null, 2)
        : String(value);

  // A native date control shows nothing for a value it cannot represent, so
  // such a value is shown as text.
  if (field.dataType === "date" && (text === "" || isCalendarDate(text)))
    return { text, input: "date" };
  if (field.dataType === "datetime") {
    if (text === "") return { text, input: "datetime-local" };
    const local = toLocalDateTime(text);
    if (local !== undefined) return { text: local, input: "datetime-local" };
  }

  // A single-line input would drop the line breaks of an existing value.
  const isMultiline =
    isMultilineFormat(field) || isEditedAsJson(field) || text.includes("\n");
  return { text, input: isMultiline ? "textarea" : "text" };
};

const parseText = (field: FieldDef, view: TextView): FieldValue => {
  const { text, input, isIncomplete } = view;
  if (isIncomplete) return INCOMPLETE_DATE;
  if (text.trim() === "") return null;
  if (input === "datetime-local") return toTimestamp(text);
  if (isEditedAsJson(field)) {
    const parsed = parseJson<FieldValue>(text);
    return isErr(parsed) ? text : parsed.data;
  }
  const value = coerceFieldValue(field, text);
  const isRounded = Number.isInteger(value) && !Number.isSafeInteger(value);
  return isRounded ? text : value;
};

export type TextEditorState = {
  text: string;
  /**
   * Pass `isIncomplete` when a native date control shows a partial or
   * impossible date. It then reports the text as empty.
   */
  setText: (text: string, options?: { isIncomplete?: boolean }) => void;
  isIncomplete: boolean;
  input: TextInputKind;
  placeholder: string;
};

export const useTextEditor = (
  editorProps: FieldEditorProps,
): TextEditorState => {
  const props = useUnderlyingValue(editorProps);
  const { field } = props;
  const [view, setView] = useView<TextView>(
    props,
    (value) => formatText(field, value),
    (next) => parseText(field, next),
  );
  return {
    text: view.text,
    setText: (text, { isIncomplete = false } = {}) =>
      setView({ ...view, text, isIncomplete }),
    isIncomplete: view.isIncomplete ?? false,
    input: view.input,
    placeholder:
      field.dataType === "period"
        ? periodFormats[field.periodFormat ?? "day"].description
        : (props.placeholder ?? "Not set"),
  };
};

export const TextEditor = (props: FieldEditorProps): ReactElement => {
  const { text, setText, isIncomplete, input, placeholder } =
    useTextEditor(props);
  const controlProps = {
    ...getControlProps(props),
    "data-slot": "binder-text-input",
    value: text,
    placeholder,
  };
  if (input === "textarea")
    return (
      <textarea
        {...controlProps}
        onChange={(event) => setText(event.target.value)}
      />
    );
  return (
    <input
      {...controlProps}
      type={input}
      onChange={({ target }) =>
        setText(target.value, { isIncomplete: target.validity.badInput })
      }
      // A partial date in an empty control causes no change event.
      onBlur={({ target }) => {
        const { badInput } = target.validity;
        if (badInput !== isIncomplete)
          setText(target.value, { isIncomplete: badInput });
      }}
    />
  );
};
