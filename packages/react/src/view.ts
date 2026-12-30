import { useState } from "react";
import { isEqual } from "@binder/utils";
import {
  type FieldValue,
  restoreAttributes,
  stripFieldAttributes,
} from "@binder/repo/model";
import type { FieldEditorProps } from "./editor.ts";

export const useUnderlyingValue = <
  P extends Pick<FieldEditorProps, "field" | "value" | "onChange">,
>(
  props: P,
): P => {
  const { field, onChange } = props;
  const value = props.value ?? null;
  const [state, setState] = useState({ valueBeforeEdits: value, value });

  let { valueBeforeEdits } = state;
  if (!isEqual(state.value, value)) {
    valueBeforeEdits = value;
    setState({ valueBeforeEdits, value });
  }

  return {
    ...props,
    value: stripFieldAttributes(field, value),
    onChange: (next: FieldValue) => {
      const restored = restoreAttributes(field, next, valueBeforeEdits);
      setState({ valueBeforeEdits, value: restored });
      onChange(restored);
    },
  };
};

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
