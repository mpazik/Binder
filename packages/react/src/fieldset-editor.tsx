import {
  type ComponentType,
  type ReactElement,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Tooltip } from "@base-ui/react/tooltip";
import {
  type FieldKey,
  type FieldValue,
  getDisplayName,
  type RecordSchema,
} from "@binder/repo/model";
import { AddField } from "./add-field.tsx";
import {
  type FieldEditorProps,
  getItems,
  type RecordLinkOptions,
  type RecordSearch,
} from "./editor.ts";
import { Field, type FieldEditors } from "./field-editor.tsx";
import { FieldDisplay, type FieldDisplayProps } from "./field-display.tsx";
import { UndoIcon } from "./icons.tsx";
import {
  excludeItems,
  type FieldErrors,
  getAddableFields,
  getDraftFields,
  getNameFieldKey,
  pickFieldsAndAddChangedOrInvalid,
  type RecordDraft,
  setDraftValue,
} from "./record-draft.ts";

export type FieldsetEditorOptions = Omit<RecordLinkOptions, "search"> & {
  editors?: FieldEditors;
  fieldEditors?: Partial<Record<FieldKey, ComponentType<FieldEditorProps>>>;
};

export type FieldsetEditorProps = FieldsetEditorOptions & {
  schema: RecordSchema;
  draft: RecordDraft;
  onChange: (draft: RecordDraft) => void;
  fields?: readonly FieldKey[];
  errors?: FieldErrors;
  search?: RecordSearch;
};

type StoredValueProps = FieldDisplayProps & {
  value: FieldValue | undefined;
  current: FieldValue | undefined;
  onRestore?: () => void;
};

const StoredValue = ({
  value: stored,
  current,
  onRestore,
  ...rest
}: StoredValueProps): ReactElement => {
  const storedItems = getItems(stored);
  const items = getItems(current);
  const removed = excludeItems(storedItems, items);
  const added = excludeItems(items, storedItems);
  // The editor still shows the other items of a list.
  const isListEdit =
    rest.field.allowMultiple && items.length > 0 && removed.length > 0;
  const props = { ...rest, value: isListEdit ? removed : stored };
  const onlyAdds =
    storedItems.length > 0 && removed.length === 0 && added.length > 0;
  const id = useId();
  const text = useRef<HTMLModElement>(null);
  const [isOpen, setOpen] = useState(false);
  const openIfTruncated = (next: boolean) => {
    const { scrollWidth = 0, clientWidth = 0 } = text.current ?? {};
    setOpen(next && scrollWidth > clientWidth);
  };
  return (
    <div
      data-slot="binder-stored-value"
      role="group"
      aria-label={`Before the change: ${getDisplayName(props.field)}`}
    >
      {onRestore && (
        <button
          type="button"
          data-slot="binder-restore"
          aria-label={`Undo change: ${getDisplayName(props.field)}`}
          aria-describedby={id}
          onClick={onRestore}
          onFocus={() => openIfTruncated(true)}
          onBlur={() => setOpen(false)}
          onMouseEnter={() => openIfTruncated(true)}
          onMouseLeave={() => setOpen(false)}
        >
          <UndoIcon />
        </button>
      )}
      {onlyAdds ? (
        <span id={id}>{added.length} added</span>
      ) : storedItems.length > 0 ? (
        <Tooltip.Root open={isOpen} onOpenChange={openIfTruncated}>
          <Tooltip.Trigger delay={200} render={<del ref={text} id={id} />}>
            <FieldDisplay {...props} />
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Positioner
              data-slot="binder-popup-position"
              anchor={text}
              align="start"
              sideOffset={2}
            >
              <Tooltip.Popup data-slot="binder-field-description">
                <FieldDisplay {...props} />
              </Tooltip.Popup>
            </Tooltip.Positioner>
          </Tooltip.Portal>
        </Tooltip.Root>
      ) : (
        <span id={id}>Was not set</span>
      )}
    </div>
  );
};

export const FieldsetEditor = ({
  schema,
  draft,
  onChange,
  fields: pickedKeys,
  errors = {},
  search,
  editors,
  fieldEditors = {},
  getRecordHref,
  recordItems,
  relationLayouts,
}: FieldsetEditorProps): ReactElement => {
  const id = useId();
  const nameKey = getNameFieldKey(schema, draft.type);
  const setValue = (key: FieldKey, value: FieldValue) =>
    onChange(setDraftValue(schema, draft, key, value));

  const focusIdAfterRender = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!focusIdAfterRender.current) return;
    const editor = document.getElementById(focusIdAfterRender.current);
    focusIdAfterRender.current = null;
    const controls = "input, select, textarea, button";
    const control = editor?.matches(controls)
      ? editor
      : editor?.querySelector<HTMLElement>(controls);
    control?.focus();
  });

  // Without these keys, a field would disappear while the user types its stored
  // value again.
  const [addedKeys, setAddedKeys] = useState<FieldKey[]>([]);
  const shownKeys = pickedKeys && [...new Set([...pickedKeys, ...addedKeys])];
  const fields = shownKeys
    ? pickFieldsAndAddChangedOrInvalid(schema, draft, shownKeys, errors)
    : getDraftFields(schema, draft, addedKeys);
  const addableFields = pickedKeys
    ? []
    : getAddableFields(
        schema,
        draft,
        fields.map(({ field }) => field.key),
      );
  const newKeys = fields
    .map(({ field }) => field.key)
    .filter((key) => shownKeys && !shownKeys.includes(key));
  if (newKeys.length > 0) setAddedKeys([...addedKeys, ...newKeys]);

  return (
    <div data-slot="binder-fieldset" data-kind={draft.kind}>
      {fields.map((draftField, index) => {
        const { field, attrs, value, isChanged, isReadOnly } = draftField;
        const { relatedTo } = draftField;
        if (relatedTo && !search) return null;
        const isHeading = index === 0 && field.key === nameKey;
        const isUpdated = draft.kind === "update" && isChanged;
        const fieldId = `${id}-${field.key}`;
        const stored = draft.kind === "update" ? draft.base[field.key] : null;
        return (
          <div
            key={field.key}
            data-slot="binder-fieldset-field"
            data-heading={isHeading || undefined}
            data-changed={isUpdated || undefined}
          >
            <Field
              id={fieldId}
              field={field}
              attrs={attrs}
              value={value}
              onChange={(next) => setValue(field.key, next)}
              errors={errors[field.key]}
              readOnly={isReadOnly}
              relatedTo={relatedTo}
              placeholder={isHeading ? getDisplayName(field) : undefined}
              search={search}
              getRecordHref={getRecordHref}
              recordItems={recordItems}
              relationLayouts={relationLayouts}
              editors={editors}
              editor={fieldEditors[field.key]}
            />
            {isUpdated && (
              <StoredValue
                field={field}
                value={stored}
                current={value}
                search={search}
                getRecordHref={getRecordHref}
                recordItems={recordItems}
                onRestore={
                  isReadOnly
                    ? undefined
                    : () => {
                        focusIdAfterRender.current = fieldId;
                        setValue(field.key, stored ?? null);
                      }
                }
              />
            )}
          </div>
        );
      })}
      {addableFields.length > 0 && (
        <AddField
          schema={schema}
          fields={addableFields}
          onAdd={(key) => {
            focusIdAfterRender.current = `${id}-${key}`;
            setAddedKeys([...addedKeys, key]);
          }}
        />
      )}
    </div>
  );
};
