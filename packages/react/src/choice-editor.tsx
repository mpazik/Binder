import type { ReactElement } from "react";
import {
  type FieldAttrDef,
  type FieldDef,
  getOptionDefsForFieldRef,
  type OptionDef,
} from "@binder/repo/model";
import {
  type FieldEditorProps,
  getControlProps,
  getItemAttributes,
  getItems,
  getLabelProps,
} from "./editor.ts";
import { ValueAttributes } from "./value-attributes.tsx";
import { useUnderlyingValue } from "./view.ts";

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

export const useChoiceEditor = (
  editorProps: FieldEditorProps,
): ChoiceEditorState => {
  const props = useUnderlyingValue(editorProps);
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
      data-slot="binder-choice-select"
      value={selected ?? ""}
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
  editorProps: FieldEditorProps,
): MultiChoiceEditorState => {
  const props = useUnderlyingValue(editorProps);
  const { value, onChange } = props;
  const selected = getItems(value).map(String);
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
    <div {...getLabelProps(props)} role="group" data-slot="binder-choice-list">
      {choices.map((choice, index) => (
        <label key={choice.key} data-slot="binder-choice">
          <input
            type="checkbox"
            data-slot="binder-choice-checkbox"
            checked={selected.includes(choice.key)}
            autoFocus={props.autoFocus && index === 0}
            onChange={() => toggle(choice.key)}
          />
          {getChoiceLabel(choice)}
          <ValueAttributes
            attributes={getItemAttributes(props.value, choice.key)}
          />
        </label>
      ))}
    </div>
  );
};
