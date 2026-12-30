import type { ComponentType } from "react";
import type { ResultAsync } from "@binder/utils";
import {
  type FieldAttrDef,
  type FieldDef,
  type FieldKey,
  type Fieldset,
  type FieldValue,
  getAttributes,
  getDisplayName,
  type QueryParams,
  stripAttributes,
} from "@binder/repo/model";

export type RecordSearch = (
  query: QueryParams,
) => ResultAsync<{ items: Fieldset[] }>;

export type RecordItemProps = {
  record: Fieldset;
  label: string;
  href?: string;
  linkAttributes: Fieldset;
};

export type RelationLayout = "inline" | "block";

export type RecordLinkOptions = {
  search?: RecordSearch;
  getRecordHref?: (uidOrKey: string) => string;
  recordItems?: {
    [recordType: string]: ComponentType<RecordItemProps> | undefined;
  };
  relationLayouts?: Partial<Record<FieldKey, RelationLayout>>;
};

export type FieldEditorProps = RecordLinkOptions & {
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

export const getItemAttributes = (
  value: FieldValue | undefined,
  underlying: FieldValue,
): Fieldset =>
  getAttributes(
    getItems(value).find((item) => stripAttributes(item) === underlying) ??
      null,
  );

type LabelProps = Pick<
  FieldEditorProps,
  "id" | "aria-label" | "aria-labelledby" | "aria-describedby"
>;

export const getLabelProps = (props: FieldEditorProps): LabelProps => ({
  id: props.id,
  "aria-label": props["aria-labelledby"]
    ? undefined
    : (props["aria-label"] ?? getDisplayName(props.field)),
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
