import {
  type ReactElement,
  type ReactNode,
  useLayoutEffect,
  useRef,
} from "react";
import type { FieldKey } from "@binder/repo/model";
import type { FieldsetEditorOptions } from "./fieldset-editor.tsx";
import { describeError } from "./save-transaction.ts";
import type {
  LoadedEditor,
  TransactionEditorState,
} from "./transaction-editor.tsx";
import { TransactionRecordEditor } from "./transaction-record-editor.tsx";
import { FailedStage, StagedConfigs } from "./transaction-stage-parts.tsx";

export const TransactionPlaceholder = ({
  editor,
}: {
  editor: Exclude<TransactionEditorState, LoadedEditor>;
}): ReactElement => {
  if (editor.status === "loading")
    return (
      <p role="status" data-slot="binder-transaction-status">
        Loading…
      </p>
    );
  if (editor.status === "discarded")
    return (
      <p role="status" data-slot="binder-transaction-status">
        {`The ${editor.stageName} was discarded. The workspace did not change.`}
      </p>
    );
  const { error, stageName, discardStage, unstageMissingRecords } = editor;
  if (discardStage)
    return (
      <FailedStage
        stageName={stageName}
        message={describeError(error)}
        onUnstageMissing={
          unstageMissingRecords && (() => void unstageMissingRecords())
        }
        onDiscard={() => void discardStage()}
      />
    );
  return (
    <p role="alert" data-slot="binder-transaction-error">
      {describeError(error)}
    </p>
  );
};

export const TransactionError = ({
  editor,
}: {
  editor: LoadedEditor;
}): ReactElement | null =>
  editor.error ? (
    <p role="alert" data-slot="binder-transaction-error">
      {editor.error}
    </p>
  ) : null;

export type RecordEditing = {
  record: number | null;
  onEdit: (id: number) => void;
  /** The edits are not saved yet. */
  onDone: () => void;
};

export type TransactionChangesProps = FieldsetEditorOptions & {
  editor: LoadedEditor;
  fields?: Partial<Record<string, readonly FieldKey[]>>;
  /**
   * Lets the host choose the one record that is open. Without it, each record
   * opens and closes by itself.
   */
  editing?: RecordEditing;
  /**
   * Receives each removal and undo before it happens. Call `change` to carry it
   * out.
   */
  confirmRemoval?: (change: () => void) => void;
};

export const TransactionForm = ({
  editor,
  fields,
  editing,
  confirmRemoval = (change) => change(),
  header,
  children,
  ...options
}: TransactionChangesProps & {
  header?: ReactNode;
  children?: ReactNode;
}): ReactElement => {
  const form = useRef<HTMLFormElement>(null);
  const focusIndexAfterRemoval = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (focusIndexAfterRemoval.current === null) return;
    const sections = form.current?.querySelectorAll<HTMLElement>(
      '[data-slot="binder-transaction-record"]',
    );
    const next = sections?.[focusIndexAfterRemoval.current] ?? sections?.[0];
    next?.focus();
    focusIndexAfterRemoval.current = null;
  });
  const remove = (index: number, change: () => void) =>
    confirmRemoval(() => {
      focusIndexAfterRemoval.current = index;
      change();
    });

  const { schema, records, status, stage, warnings } = editor;
  const configs = stage?.configs ?? [];
  const isFinished = status === "saved" || status === "unknown";
  const openRecord = editing?.record ?? null;
  return (
    <form
      ref={form}
      data-slot="binder-transaction"
      aria-label="Changes"
      // Enter in a text field must not save the whole transaction.
      onSubmit={(event) => event.preventDefault()}
    >
      {header}
      {stage && configs.length > 0 && (
        <StagedConfigs
          stageName={stage.name}
          configs={configs}
          isLocked={status === "saving" || status === "unconfirmed"}
          onRemove={
            isFinished || openRecord !== null
              ? undefined
              : (index) =>
                  remove(index, () => stage.removeConfig(configs[index]!.ref))
          }
        />
      )}
      <div data-slot="binder-transaction-records">
        {records.map((record, index) => (
          <TransactionRecordEditor
            {...options}
            key={`${stage?.revision ?? 0}-${record.id}`}
            record={record}
            status={status}
            schema={schema}
            onChange={(next) => editor.change(record.id, next)}
            onUndo={confirmRemoval}
            onDiscard={
              stage || records.length > 1
                ? () =>
                    remove(configs.length + index, () =>
                      editor.discard(record.id),
                    )
                : undefined
            }
            discardLabel={stage && `Remove from ${stage.name}`}
            editing={
              editing && {
                isOpen: openRecord === record.id,
                isOtherRecordOpen:
                  openRecord !== null && openRecord !== record.id,
                onEdit: () => editing.onEdit(record.id),
                onDone: editing.onDone,
              }
            }
            fields={fields?.[record.draft.type]}
            search={editor.search}
          />
        ))}
      </div>
      {warnings.length > 0 && (
        <div role="alert" data-slot="binder-transaction-warnings">
          <p>{`${stage ? "Applied" : "Saved"}, but a step after it failed:`}</p>
          <ul>
            {warnings.map((warning, index) => (
              <li key={index}>
                {describeError(warning)}
                {warning.suggestion && <div>{warning.suggestion}</div>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {children}
    </form>
  );
};

export const TransactionChanges: (
  props: TransactionChangesProps,
) => ReactElement = TransactionForm;
