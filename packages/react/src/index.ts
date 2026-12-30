// A host needs these to write a data source or an editor, and cannot install
// the internal packages that define them.
export { fail, isErr, ok } from "@binder/utils";
export type {
  ErrorObject,
  IsoTimestamp,
  Result,
  ResultAsync,
} from "@binder/utils";
export type {
  EntityRef,
  FieldAttrDef,
  FieldChangesetInput,
  FieldDef,
  Fieldset,
  FieldValue,
  QueryParams,
  RecordSchema,
  Transaction,
  TransactionHash,
  TransactionRef,
} from "@binder/repo/model";
export type {
  FieldEditorProps,
  RecordItemProps,
  RecordLinkOptions,
  RecordSearch,
  RelationLayout,
} from "./editor.ts";
export {
  defaultEditors,
  Field,
  FieldEditor,
  type FieldEditorOptions,
  type FieldEditors,
} from "./field-editor.tsx";
export {
  TextEditor,
  type TextEditorState,
  type TextInputKind,
  useTextEditor,
} from "./text-editor.tsx";
export {
  type Choice,
  ChoiceEditor,
  type ChoiceEditorState,
  MultiChoiceEditor,
  type MultiChoiceEditorState,
  useChoiceEditor,
  useMultiChoiceEditor,
} from "./choice-editor.tsx";
export {
  RelationEditor,
  type RelationEditorState,
  type RelationResults,
  useRelationEditor,
} from "./relation-editor.tsx";
export { RelationListEditor } from "./relation-list-editor.tsx";
export type { RelationMatch } from "./linked-record.ts";
export {
  ListEditor,
  type ListEditorProps,
  type ListEditorState,
  type ListRow,
  useListEditor,
} from "./list-editor.tsx";
export { TagEditor, type TagEditorState, useTagEditor } from "./tag-editor.tsx";
export { FieldDisplay, type FieldDisplayProps } from "./field-display.tsx";
export {
  RelationDisplay,
  type RelationDisplayProps,
} from "./relation-display.tsx";
export {
  FieldsetDisplay,
  type FieldsetDisplayProps,
} from "./fieldset-display.tsx";
export {
  TransactionDisplay,
  type TransactionDisplayProps,
} from "./transaction-display.tsx";
export { validateField } from "./validate-field.ts";
export type {
  DataSource,
  PostSaveWarning,
  SavedTransaction,
  StagedTransaction,
  StageEdit,
  StageSource,
  TransactInput,
  TransactionProposal,
} from "./data-source.ts";
export { createHttpDataSource, createHttpStage } from "./http-data-source.ts";
export type { StagedConfig, StageWording } from "./stage.ts";
export {
  createRecordDraft,
  type DraftField,
  draftToInput,
  type FieldErrors,
  getDraftFields,
  type RecordDraft,
  setDraftValue,
  validateDraft,
} from "./record-draft.ts";
export {
  FieldsetEditor,
  type FieldsetEditorOptions,
  type FieldsetEditorProps,
} from "./fieldset-editor.tsx";
export {
  type RecordEditing,
  TransactionChanges,
  type TransactionChangesProps,
  TransactionError,
  TransactionPlaceholder,
} from "./transaction-changes.tsx";
export {
  isEditorLoaded,
  type LoadedEditor,
  type StageState,
  TransactionEditor,
  type TransactionEditorOptions,
  type TransactionEditorProps,
  type TransactionEditorState,
  type TransactionRecord,
  type TransactionStatus,
  type UnsavedChanges,
  useTransactionEditor,
} from "./transaction-editor.tsx";
