import type { ReactElement } from "react";
import {
  type FieldAttrDef,
  type FieldDef,
  type FieldValue,
  getOptionDefsForFieldRef,
  type OptionDef,
} from "@binder/repo/model";
import {
  type FieldEditorProps,
  getControlProps,
  getLabelProps,
} from "./editor.ts";

export type Choice = OptionDef & {
  name: string;
  isUnavailable?: true;
};

export type ChoiceEditorState = {
  choices: Choice[];
  selected: string | null;
  select: (key: string | null) => void;
};

const booleanOptions: OptionDef[] = [
  { key: "true", name: "Yes" },
  { key: "false", name: "No" },
];

const getOptions = (field: FieldDef, attrs?: FieldAttrDef): OptionDef[] =>
  field.dataType === "boolean"
    ? booleanOptions
    : (getOptionDefsForFieldRef(field, attrs) ?? []);

const getChoices = (
  { field, attrs }: FieldEditorProps,
  selected: string[],
): Choice[] => {
  const options = getOptions(field, attrs);
  const optionKeys = options.map(({ key }) => key);
  const unavailable = [...new Set(selected)].filter(
    (key) => !optionKeys.includes(key),
  );
  return [
    ...options.map((option) => ({
      ...option,
      name: option.name ?? option.key,
    })),
    ...unavailable.map((key) => ({
      key,
      name: key,
      isUnavailable: true as const,
    })),
  ];
};

const getChoiceLabel = ({ name, isUnavailable }: Choice): string =>
  isUnavailable ? `${name} (unavailable)` : name;

export const useChoiceEditor = (props: FieldEditorProps): ChoiceEditorState => {
  const { field, value, onChange } = props;
  const isBoolean = field.dataType === "boolean";
  const selected = value === null || value === undefined ? null : String(value);

  return {
    choices: getChoices(props, selected === null ? [] : [selected]),
    selected,
    select: (key) => onChange(isBoolean && key !== null ? key === "true" : key),
  };
};

export const ChoiceEditor = (props: FieldEditorProps): ReactElement => {
  const { choices, selected, select } = useChoiceEditor(props);
  return (
    <select
      {...getControlProps(props)}
      data-slot="choice-select"
      value={selected ?? ""}
      disabled={props.readOnly}
      onChange={(event) => select(event.target.value || null)}
    >
      <option value="">Not set</option>
      {choices.map((choice) => (
        <option key={choice.key} value={choice.key}>
          {getChoiceLabel(choice)}
        </option>
      ))}
    </select>
  );
};

const MAX_CHECKBOXES = 7;

export const fitsCheckboxes = (
  field: FieldDef,
  attrs?: FieldAttrDef,
): boolean => {
  const count = getOptions(field, attrs).length;
  return field.dataType === "option" && count > 0 && count <= MAX_CHECKBOXES;
};

export type MultiChoiceEditorState = {
  choices: Choice[];
  selected: string[];
  toggle: (key: string) => void;
};

export const useMultiChoiceEditor = (
  props: FieldEditorProps,
): MultiChoiceEditorState => {
  const { value = null, onChange } = props;
  const items: readonly FieldValue[] = Array.isArray(value)
    ? value
    : value === null
      ? []
      : [value];
  const selected = items.map(String);
  return {
    choices: getChoices(props, selected),
    selected,
    toggle: (key) => {
      const next = selected.includes(key)
        ? selected.filter((it) => it !== key)
        : [...selected, key];
      onChange(next.length > 0 ? next : null);
    },
  };
};

export const MultiChoiceEditor = (props: FieldEditorProps): ReactElement => {
  const { choices, selected, toggle } = useMultiChoiceEditor(props);
  return (
    <div {...getLabelProps(props)} role="group" data-slot="choice-list">
      {choices.map((choice, index) => (
        <label key={choice.key} data-slot="choice">
          <input
            type="checkbox"
            data-slot="choice-checkbox"
            checked={selected.includes(choice.key)}
            disabled={props.readOnly}
            autoFocus={props.autoFocus && index === 0}
            onChange={() => toggle(choice.key)}
          />
          {getChoiceLabel(choice)}
        </label>
      ))}
    </div>
  );
};
