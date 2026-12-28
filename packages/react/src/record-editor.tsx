import {
  type ComponentType,
  type ReactElement,
  useId,
  useLayoutEffect,
  useRef,
} from "react";
import type { FieldKey, FieldValue, RecordSchema } from "@binder/repo/model";
import type { FieldEditorProps, RecordSearch } from "./editor.ts";
import { Field, FieldEditor, type FieldEditors } from "./field-editor.tsx";
import {
  type DraftField,
  type FieldErrors,
  getDraftFields,
  type RecordDraft,
  setDraftValue,
} from "./record-draft.ts";

export type RecordEditorOptions = {
  editors?: FieldEditors;
  fieldEditors?: Partial<Record<FieldKey, ComponentType<FieldEditorProps>>>;
};

export type RecordEditorProps = RecordEditorOptions & {
  schema: RecordSchema;
  draft: RecordDraft;
  onChange: (draft: RecordDraft) => void;
  errors?: FieldErrors;
  readOnly?: boolean;
  search?: RecordSearch;
};

const StoredValue = ({
  field,
  attrs,
  value,
  search,
  editors,
  onRestore,
}: DraftField & {
  search?: RecordSearch;
  editors?: FieldEditors;
  onRestore?: () => void;
}): ReactElement => (
  <details data-slot="stored-value">
    <summary>Changed</summary>
    <FieldEditor
      field={field}
      attrs={attrs && { ...attrs, required: false }}
      value={value}
      onChange={() => {}}
      readOnly
      search={search}
      editors={editors}
      aria-label={`Stored ${field.name}`}
    />
    {onRestore && (
      <button
        type="button"
        data-slot="restore"
        aria-label={`Undo change: ${field.name}`}
        onClick={onRestore}
      >
        Undo change
      </button>
    )}
  </details>
);

export const RecordEditor = ({
  schema,
  draft,
  onChange,
  errors = {},
  readOnly,
  search,
  editors,
  fieldEditors = {},
}: RecordEditorProps): ReactElement => {
  const id = useId();
  const setValue = (key: FieldKey, value: FieldValue) =>
    onChange(setDraftValue(schema, draft, key, value));

  const focusIdAfterUndo = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!focusIdAfterUndo.current) return;
    const editor = document.getElementById(focusIdAfterUndo.current);
    focusIdAfterUndo.current = null;
    const controls = "input, select, textarea, button";
    const control = editor?.matches(controls)
      ? editor
      : editor?.querySelector<HTMLElement>(controls);
    control?.focus();
  });

  return (
    <div data-slot="record">
      {getDraftFields(schema, draft).map((draftField) => {
        const { field, attrs, value, isChanged, isReadOnly } = draftField;
        const isLocked = readOnly || isReadOnly;
        const fieldId = `${id}-${field.key}`;
        const stored = draft.kind === "update" ? draft.base[field.key] : null;
        return (
          <div key={field.key} data-slot="record-field">
            <Field
              id={fieldId}
              field={field}
              attrs={attrs}
              value={value}
              onChange={(next) => setValue(field.key, next)}
              errors={errors[field.key]}
              readOnly={isLocked}
              search={search}
              editors={editors}
              editor={fieldEditors[field.key]}
            />
            {draft.kind === "update" && isChanged && (
              <StoredValue
                {...draftField}
                value={stored}
                search={search}
                editors={editors}
                onRestore={
                  isLocked
                    ? undefined
                    : () => {
                        focusIdAfterUndo.current = fieldId;
                        setValue(field.key, stored ?? null);
                      }
                }
              />
            )}
          </div>
        );
      })}
    </div>
  );
};
