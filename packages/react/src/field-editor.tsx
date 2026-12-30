import {
  type ComponentType,
  Fragment,
  type ReactElement,
  useId,
  useRef,
  useState,
} from "react";
import { Tooltip } from "@base-ui/react/tooltip";
import {
  getAttributes,
  getDisplayName,
  type RecordDataType,
} from "@binder/repo/model";
import {
  ChoiceEditor,
  fitsCheckboxes,
  MultiChoiceEditor,
} from "./choice-editor.tsx";
import { type FieldEditorProps, getLabelProps } from "./editor.ts";
import { FieldDisplay } from "./field-display.tsx";
import { ListEditor } from "./list-editor.tsx";
import { RelationEditor } from "./relation-editor.tsx";
import { RelationListEditor } from "./relation-list-editor.tsx";
import { isTagField, TagEditor } from "./tag-editor.tsx";
import { TextEditor } from "./text-editor.tsx";
import { ValueAttributes } from "./value-attributes.tsx";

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
  object: TextEditor,
  query: TextEditor,
  image: TextEditor,
} as const satisfies Record<RecordDataType, ComponentType<FieldEditorProps>>;

export type FieldEditorOptions = {
  editors?: FieldEditors;
  editor?: ComponentType<FieldEditorProps>;
  readOnly?: boolean;
  relatedTo?: string;
};

export const FieldEditor = ({
  editors,
  editor: CustomEditor,
  readOnly,
  relatedTo,
  ...props
}: FieldEditorProps & FieldEditorOptions): ReactElement => {
  const { key, dataType, allowMultiple, userReadonly } = props.field;
  const allEditors: FieldEditors = { ...defaultEditors, ...editors };
  const Editor = allEditors[dataType] ?? TextEditor;
  const isAssignedByBinder = dataType === "seqId" || dataType === "uid";
  if (readOnly || relatedTo || userReadonly || isAssignedByBinder)
    return (
      <div {...getLabelProps(props)} role="group" data-slot="binder-read-only">
        <FieldDisplay
          field={props.field}
          value={props.value}
          relatedTo={relatedTo}
          search={props.search}
          getRecordHref={props.getRecordHref}
          recordItems={props.recordItems}
          relationLayouts={props.relationLayouts}
        />
      </div>
    );
  // The key resets the editor state when the host switches to another field.
  if (CustomEditor) return <CustomEditor key={key} {...props} />;
  if (!allowMultiple)
    return (
      <Fragment key={key}>
        <Editor {...props} />
        <ValueAttributes attributes={getAttributes(props.value ?? null)} />
      </Fragment>
    );
  if (Editor === ChoiceEditor && fitsCheckboxes(props.field, props.attrs))
    return <MultiChoiceEditor key={key} {...props} />;
  if (Editor === TextEditor && isTagField(props.field))
    return <TagEditor key={key} {...props} />;
  if (Editor === RelationEditor && props.search)
    return <RelationListEditor key={key} {...props} search={props.search} />;
  return <ListEditor key={key} {...props} item={Editor} />;
};

type FieldLabelProps = {
  id: string;
  name: string;
  isRequired: boolean;
  description?: string;
  isDescriptionOpen: boolean;
  setDescriptionOpen: (isOpen: boolean) => void;
};

const FieldLabel = ({
  id,
  name,
  isRequired,
  description,
  isDescriptionOpen,
  setDescriptionOpen,
}: FieldLabelProps): ReactElement => {
  const label = useRef<HTMLLabelElement>(null);
  const labelProps = {
    id: `${id}-label`,
    "data-slot": "binder-field-label",
    children: (
      <>
        {name}
        {isRequired && (
          <span data-slot="binder-field-required" aria-hidden="true">
            {" *"}
          </span>
        )}
      </>
    ),
  };
  if (!description) return <label {...labelProps} htmlFor={id} />;
  return (
    <>
      <Tooltip.Root open={isDescriptionOpen} onOpenChange={setDescriptionOpen}>
        <Tooltip.Trigger
          {...labelProps}
          delay={200}
          render={<label ref={label} htmlFor={id} />}
        />
        <Tooltip.Portal>
          <Tooltip.Positioner
            data-slot="binder-popup-position"
            anchor={label}
            align="start"
            sideOffset={2}
          >
            <Tooltip.Popup data-slot="binder-field-description">
              {description}
            </Tooltip.Popup>
          </Tooltip.Positioner>
        </Tooltip.Portal>
      </Tooltip.Root>
      {/* Screen readers read the description also while the tooltip is closed. */}
      <span hidden id={`${id}-description`}>
        {description}
      </span>
    </>
  );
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
  const [isDescriptionOpen, setDescriptionOpen] = useState(false);

  return (
    <div
      data-slot="binder-field"
      data-type={field.dataType}
      // A label cannot receive the focus. The description opens when the user
      // reaches the control with Tab.
      onKeyUp={(event) => {
        if (event.key === "Tab") setDescriptionOpen(true);
      }}
      onKeyDown={() => setDescriptionOpen(false)}
      onBlur={() => setDescriptionOpen(false)}
    >
      <FieldLabel
        id={id}
        name={getDisplayName(field)}
        isRequired={attrs?.required === true}
        description={description}
        isDescriptionOpen={isDescriptionOpen}
        setDescriptionOpen={setDescriptionOpen}
      />
      <FieldEditor
        {...props}
        id={id}
        aria-labelledby={`${id}-label`}
        aria-describedby={describedBy.join(" ") || undefined}
      />
      {errors.length > 0 && (
        <ul data-slot="binder-field-errors" id={`${id}-errors`}>
          {errors.map((error) => (
            <li key={error}>{error}</li>
          ))}
        </ul>
      )}
    </div>
  );
};
