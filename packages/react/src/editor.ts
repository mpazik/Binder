import type { ResultAsync } from "@binder/utils";
import type {
  FieldAttrDef,
  FieldDef,
  Fieldset,
  FieldValue,
  QueryParams,
} from "@binder/repo/model";

export type RecordSearch = (
  query: QueryParams,
) => ResultAsync<{ items: Fieldset[] }>;

export type FieldEditorProps = {
  field: FieldDef;
  attrs?: FieldAttrDef;
  value: FieldValue | undefined;
  /**
   * Receives `null` when the field has no value. Text that does not fit the
   * data type, such as "12a" for an integer, arrives as the written text, and
   * `validateField` reports it.
   */
  onChange: (value: FieldValue) => void;
  errors?: readonly string[];
  search?: RecordSearch;
  getRecordHref?: (uidOrKey: string) => string;
  placeholder?: string;
  autoFocus?: boolean;
  id?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
};

export const getItems = (
  value: FieldValue | undefined,
): readonly FieldValue[] => {
  if (value === null || value === undefined) return [];
  return Array.isArray(value) ? value : [value];
};

type LabelProps = Pick<
  FieldEditorProps,
  "id" | "aria-label" | "aria-labelledby" | "aria-describedby"
>;

export const getLabelProps = (props: FieldEditorProps): LabelProps => ({
  id: props.id,
  "aria-label": props["aria-labelledby"]
    ? undefined
    : (props["aria-label"] ?? props.field.name),
  "aria-labelledby": props["aria-labelledby"],
  "aria-describedby": props["aria-describedby"],
});

export const getControlProps = (
  props: FieldEditorProps,
): LabelProps & {
  autoFocus?: boolean;
  "aria-invalid"?: true;
  "aria-required"?: true;
} => ({
  ...getLabelProps(props),
  autoFocus: props.autoFocus,
  "aria-invalid": props.errors?.length ? true : undefined,
  "aria-required": props.attrs?.required ? true : undefined,
});
