import type { ReactElement } from "react";
import { getOptionDefsForFieldRef, type OptionDef } from "@binder/repo/model";
import { type FieldEditorProps, getControlProps } from "./editor.ts";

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

export const useChoiceEditor = (props: FieldEditorProps): ChoiceEditorState => {
  const { field, attrs, value, onChange } = props;
  const isBoolean = field.dataType === "boolean";
  const options = isBoolean
    ? booleanOptions
    : (getOptionDefsForFieldRef(field, attrs) ?? []);
  const selected = value === null || value === undefined ? null : String(value);

  const choices: Choice[] = options.map((option) => ({
    ...option,
    name: option.name ?? option.key,
  }));
  if (selected !== null && !options.some(({ key }) => key === selected))
    choices.push({ key: selected, name: selected, isUnavailable: true });

  return {
    choices,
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
      {choices.map(({ key, name, isUnavailable }) => (
        <option key={key} value={key}>
          {isUnavailable ? `${name} (unavailable)` : name}
        </option>
      ))}
    </select>
  );
};
