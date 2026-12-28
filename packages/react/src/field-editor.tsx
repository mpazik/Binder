import { type ComponentType, type ReactElement, useId } from "react";
import type { RecordDataType } from "@binder/repo/model";
import {
  ChoiceEditor,
  fitsCheckboxes,
  MultiChoiceEditor,
} from "./choice-editor.tsx";
import type { FieldEditorProps } from "./editor.ts";
import { ListEditor } from "./list-editor.tsx";
import { RelationEditor } from "./relation-editor.tsx";
import { isTagField, TagEditor } from "./tag-editor.tsx";
import { TextEditor } from "./text-editor.tsx";

export type FieldEditors = Partial<
  Record<string, ComponentType<FieldEditorProps>>
>;

export const defaultEditors = {
  seqId: TextEditor,
  uid: TextEditor,
  relation: RelationEditor,
  boolean: ChoiceEditor,
  integer: TextEditor,
  decimal: TextEditor,
  plaintext: TextEditor,
  richtext: TextEditor,
  date: TextEditor,
  datetime: TextEditor,
  period: TextEditor,
  option: ChoiceEditor,
  uri: TextEditor,
  fileHash: TextEditor,
  interval: TextEditor,
  duration: TextEditor,
  query: TextEditor,
  image: TextEditor,
} as const satisfies Record<RecordDataType, ComponentType<FieldEditorProps>>;

export type FieldEditorOptions = {
  editors?: FieldEditors;
  editor?: ComponentType<FieldEditorProps>;
};

export const FieldEditor = ({
  editors,
  editor: CustomEditor,
  ...props
}: FieldEditorProps & FieldEditorOptions): ReactElement => {
  const { key, dataType, allowMultiple, userReadonly } = props.field;
  const allEditors: FieldEditors = { ...defaultEditors, ...editors };
  const Editor = allEditors[dataType] ?? TextEditor;
  const isAssignedByBinder = dataType === "seqId" || dataType === "uid";
  const editorProps = {
    ...props,
    readOnly: props.readOnly || userReadonly || isAssignedByBinder,
  };
  // The key resets the editor state when the host switches to another field.
  if (CustomEditor) return <CustomEditor key={key} {...editorProps} />;
  if (!allowMultiple) return <Editor key={key} {...editorProps} />;
  if (Editor === ChoiceEditor && fitsCheckboxes(props.field, props.attrs))
    return <MultiChoiceEditor key={key} {...editorProps} />;
  if (Editor === TextEditor && isTagField(props.field))
    return <TagEditor key={key} {...editorProps} />;
  return <ListEditor key={key} {...editorProps} item={Editor} />;
};

export const Field = (
  props: Omit<
    FieldEditorProps,
    "aria-label" | "aria-labelledby" | "aria-describedby"
  > &
    FieldEditorOptions,
): ReactElement => {
  const { field, attrs } = props;
  const errors = [...new Set(props.errors)];
  const generatedId = useId();
  const id = props.id ?? generatedId;
  const description = attrs?.description ?? field.description;
  const describedBy = [
    description && `${id}-description`,
    errors.length > 0 && `${id}-errors`,
  ].filter(Boolean);

  return (
    <div data-slot="field" data-type={field.dataType}>
      <label data-slot="field-label" id={`${id}-label`} htmlFor={id}>
        {field.name}
        {attrs?.required && (
          <span data-slot="field-required" aria-hidden="true">
            {" *"}
          </span>
        )}
      </label>
      {description && (
        <p data-slot="field-description" id={`${id}-description`}>
          {description}
        </p>
      )}
      <FieldEditor
        {...props}
        id={id}
        aria-labelledby={`${id}-label`}
        aria-describedby={describedBy.join(" ") || undefined}
      />
      {errors.length > 0 && (
        <ul data-slot="field-errors" id={`${id}-errors`}>
          {errors.map((error) => (
            <li key={error}>{error}</li>
          ))}
        </ul>
      )}
    </div>
  );
};
