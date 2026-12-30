import type { MouseEvent, ReactElement } from "react";
import {
  type FieldDef,
  type FieldKey,
  type FieldValue,
  getDisplayName,
  type RecordSchema,
} from "@binder/repo/model";
import { getItems, type RecordLinkOptions } from "./editor.ts";
import { FieldDisplay, type FieldDisplayProps } from "./field-display.tsx";
import { ArrowIcon, UndoIcon } from "./icons.tsx";
import {
  type DraftField,
  excludeItems,
  getNameFieldKey,
  isSameValue,
  pickFieldsAndAddChangedOrInvalid,
  type RecordDraft,
  validateDraft,
} from "./record-draft.ts";

type DisplayOptions = Omit<
  FieldDisplayProps,
  "field" | "value" | "relatedTo" | "relationLayouts"
>;

export const ListChange = ({
  field,
  removed,
  added,
  ...links
}: DisplayOptions & {
  field: FieldDef;
  removed: FieldValue[];
  added: FieldValue[];
}): ReactElement => (
  <>
    {removed.length > 0 && (
      <del>
        <FieldDisplay field={field} value={removed} {...links} />
      </del>
    )}
    {added.length > 0 && (
      <ins>
        <span aria-hidden="true">+</span>
        <FieldDisplay field={field} value={added} {...links} />
      </ins>
    )}
  </>
);

type ChangeProps = DisplayOptions & {
  field: FieldDef;
  stored: FieldValue | undefined;
  value: FieldValue | undefined;
};

export const Change = ({
  field,
  stored,
  value,
  ...links
}: ChangeProps): ReactElement => {
  const storedItems = getItems(stored);
  const items = getItems(value);
  const removed = excludeItems(storedItems, items);
  const added = excludeItems(items, storedItems);
  const isListEdit =
    field.allowMultiple &&
    storedItems.length > 0 &&
    items.length > 0 &&
    removed.length + added.length > 0;
  if (isListEdit)
    return (
      <ListChange field={field} removed={removed} added={added} {...links} />
    );
  return (
    <>
      {storedItems.length > 0 ? (
        <del>
          <FieldDisplay field={field} value={stored} {...links} />
        </del>
      ) : (
        <FieldDisplay field={field} value={null} />
      )}
      <ArrowIcon />
      <ins>
        <FieldDisplay field={field} value={value} {...links} />
      </ins>
    </>
  );
};

export type ReviewedValueProps = RecordLinkOptions & {
  field: FieldDef;
  draft: RecordDraft;
  value: FieldValue | undefined;
  relatedTo?: string;
  onUndo?: (key: FieldKey, stored: FieldValue) => void;
};

export const ReviewedValue = ({
  field,
  draft,
  value,
  relatedTo,
  onUndo,
  relationLayouts,
  ...links
}: ReviewedValueProps): ReactElement => {
  const stored = draft.kind === "update" ? draft.base[field.key] : undefined;
  const isChanged = draft.kind === "update" && !isSameValue(stored, value);
  if (!isChanged)
    return (
      <FieldDisplay
        field={field}
        value={value}
        relatedTo={relatedTo}
        relationLayouts={relationLayouts}
        {...links}
      />
    );

  const undo = (event: MouseEvent<HTMLElement>) => {
    // The focused button disappears with its change.
    event.currentTarget.closest("section")?.focus();
    onUndo?.(field.key, stored ?? null);
  };
  return (
    <span data-slot="binder-change">
      <Change field={field} stored={stored} value={value} {...links} />
      {onUndo && (
        <button
          type="button"
          data-slot="binder-restore"
          aria-label={`Undo change: ${getDisplayName(field)}`}
          onClick={undo}
        >
          <UndoIcon />
        </button>
      )}
    </span>
  );
};

export type RecordChangesProps = Omit<
  ReviewedValueProps,
  "field" | "value" | "relatedTo"
> & {
  schema: RecordSchema;
  alwaysShownFields?: readonly FieldKey[];
};

export const RecordChanges = ({
  schema,
  draft,
  alwaysShownFields = [],
  ...props
}: RecordChangesProps): ReactElement | null => {
  const missing = validateDraft(schema, draft);
  const nameKey = getNameFieldKey(schema, draft.type);
  const isShownInRecordHeader = ({ field, value }: DraftField) =>
    field.key === nameKey && getItems(value).length > 0;
  const rows = pickFieldsAndAddChangedOrInvalid(
    schema,
    draft,
    alwaysShownFields,
    missing,
  ).filter((it) => !isShownInRecordHeader(it));
  if (rows.length === 0) return null;
  return (
    <dl data-slot="binder-record-changes">
      {rows.map(({ field, value, relatedTo }) => (
        <div key={field.key} data-slot="binder-record-change">
          <dt data-slot="binder-field-label">{getDisplayName(field)}</dt>
          <dd>
            {missing[field.key] && getItems(value).length === 0 ? (
              <span data-slot="binder-value-missing">Required</span>
            ) : (
              <ReviewedValue
                field={field}
                draft={draft}
                value={value}
                relatedTo={relatedTo}
                {...props}
              />
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
};
