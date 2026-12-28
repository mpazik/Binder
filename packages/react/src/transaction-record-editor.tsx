import { type ReactElement, useState } from "react";
import type { FieldDef, FieldKey, FieldValue } from "@binder/repo/model";
import { FieldsetDisplay } from "./fieldset-display.tsx";
import {
  FieldsetEditor,
  type FieldsetEditorProps,
} from "./fieldset-editor.tsx";
import { RecordChanges, ReviewedValue } from "./record-changes.tsx";
import {
  draftToInput,
  getDraftFields,
  getDraftValues,
  getNameFieldKey,
  type RecordDraft,
  setDraftValue,
} from "./record-draft.ts";
import type {
  TransactionRecord,
  TransactionStatus,
} from "./loaded-transaction.ts";

const actionNames = { create: "New", update: "Change", delete: "Delete" };

const getRecordName = (draft: RecordDraft): string => {
  const { title, name, key } = getDraftValues(draft);
  return String(title ?? name ?? key ?? "");
};

export type TransactionRecordEditorProps = Omit<
  FieldsetEditorProps,
  "draft" | "errors"
> & {
  record: TransactionRecord;
  status: TransactionStatus;
  onDiscard?: () => void;
  discardLabel?: string;
};

export const TransactionRecordEditor = ({
  record: { draft, errors, problems, hasProposedValues },
  status,
  onDiscard,
  discardLabel = "Discard",
  ...props
}: TransactionRecordEditorProps): ReactElement => {
  const { schema, fields: pickedKeys, onChange } = props;
  const { search, getRecordHref, recordItems, relationLayouts } = props;
  const links = { search, getRecordHref, recordItems, relationLayouts };
  const isDelete = draft.kind === "delete";
  const isFinished = status === "saved" || status === "unknown";
  const hasErrors = Object.keys(errors).length > 0;

  const [isOpen, setOpen] = useState(!isDelete && !hasProposedValues);
  // Only the form can show and correct an error. It stays open afterwards, so
  // that it does not close while the user types.
  if (hasErrors && !isOpen && !isDelete) setOpen(true);

  const isForm = isOpen && !isDelete && !isFinished;
  const canToggle =
    !isFinished && (isDelete || hasProposedValues) && !hasErrors;
  const toggleName = isDelete
    ? isOpen
      ? "Hide values"
      : "Show values"
    : isOpen
      ? "Done"
      : "Edit";

  const nameKey = getNameFieldKey(schema, draft.type);
  const nameField = nameKey && (schema.fields[nameKey] as FieldDef | undefined);
  const isNameInForm =
    isForm && nameKey && (!pickedKeys || pickedKeys[0] === nameKey);
  const actionName =
    draft.kind === "update" && !hasProposedValues
      ? "Edit"
      : actionNames[draft.kind];
  const action = `${actionName} ${schema.types[draft.type]?.name ?? draft.type}`;
  const name = getRecordName(draft);
  const title = name ? `${action}: ${name}` : action;

  const undo = (key: FieldKey, stored: FieldValue) =>
    onChange(setDraftValue(schema, draft, key, stored));
  const values = getDraftValues(draft);
  return (
    <section
      data-slot="binder-transaction-record"
      data-kind={draft.kind}
      aria-label={title}
      tabIndex={-1}
      inert={status === "saving" || status === "unconfirmed"}
    >
      <header data-slot="binder-transaction-record-header">
        <h3>
          <span data-slot="binder-record-action">{action}</span>
          {!isNameInForm && name && (
            <span data-slot="binder-record-name">
              {nameField && nameKey && values[nameKey] ? (
                <ReviewedValue
                  field={nameField}
                  draft={draft}
                  value={values[nameKey]}
                  onUndo={isFinished ? undefined : undo}
                />
              ) : (
                name
              )}
            </span>
          )}
        </h3>
        {canToggle && (
          <button
            type="button"
            data-slot="binder-record-toggle"
            aria-label={`${toggleName}: ${name || action}`}
            aria-expanded={isOpen}
            onClick={() => setOpen(!isOpen)}
          >
            {toggleName}
          </button>
        )}
        {onDiscard && !isFinished && (
          <button
            type="button"
            data-slot="binder-discard"
            aria-label={`${discardLabel}: ${title}`}
            onClick={onDiscard}
          >
            {discardLabel}
          </button>
        )}
      </header>
      {problems.length > 0 && (
        <ul data-slot="binder-field-errors">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}
      {isForm && <FieldsetEditor {...props} draft={draft} errors={errors} />}
      {isDelete && isOpen && (
        <FieldsetDisplay
          schema={schema}
          values={values}
          fields={getDraftFields(schema, draft)
            .map(({ field }) => field.key)
            .filter((key) => key !== nameKey)}
          {...links}
        />
      )}
      {!isDelete && !isForm && (
        <RecordChanges
          schema={schema}
          draft={draft}
          alwaysShownFields={pickedKeys}
          onUndo={isFinished ? undefined : undo}
          {...links}
        />
      )}
      {!isForm && draftToInput(schema, draft) === null && (
        <p data-slot="binder-record-unchanged">No changes</p>
      )}
    </section>
  );
};
