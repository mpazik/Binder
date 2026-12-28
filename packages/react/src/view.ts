import { useState } from "react";
import { isEqual } from "@binder/utils";
import type { FieldValue } from "@binder/repo/model";

export const useView = <T>(
  props: {
    value: FieldValue | undefined;
    onChange: (value: FieldValue) => void;
  },
  format: (value: FieldValue) => T,
  parse: (view: T) => FieldValue,
): [view: T, setView: (view: T) => void] => {
  const value = props.value ?? null;
  const [state, setState] = useState(() => ({ value, view: format(value) }));

  let view = state.view;
  if (!isEqual(state.value, value)) {
    view = format(value);
    setState({ value, view });
  }

  const setView = (next: T) => {
    const parsed = parse(next);
    setState({ value: parsed, view: next });
    if (!isEqual(parsed, value)) props.onChange(parsed);
  };

  return [view, setView];
};
