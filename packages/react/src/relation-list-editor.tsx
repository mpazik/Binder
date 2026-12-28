import { type ReactElement, useRef } from "react";
import { type FieldValue, getRelationRef } from "@binder/repo/model";
import {
  type FieldEditorProps,
  getItems,
  type RecordSearch,
} from "./editor.ts";
import { FieldDisplay } from "./field-display.tsx";
import { RemoveIcon } from "./icons.tsx";
import { RelationEditor } from "./relation-editor.tsx";

export const RelationListEditor = (
  props: FieldEditorProps & { search: RecordSearch },
): ReactElement => {
  const { field, value, onChange, search, getRecordHref } = props;
  const container = useRef<HTMLDivElement>(null);
  const items = getItems(value);
  const itemField = { ...field, allowMultiple: false };
  const name = props["aria-label"] ?? field.name;

  const add = (added: FieldValue) => {
    if (added === null) return;
    const isLinked = items.some((it) => getRelationRef(it) === added);
    if (!isLinked) onChange([...items, added] as FieldValue);
  };
  const remove = (index: number) => {
    const next = items.filter((_, i) => i !== index);
    onChange(next.length > 0 ? (next as FieldValue) : null);
    // The focused button disappears with its record.
    container.current?.querySelector("input")?.focus();
  };

  return (
    <div ref={container} data-slot="tags">
      {items.map((item, index) => (
        <span key={getRelationRef(item) ?? index} data-slot="tag">
          <FieldDisplay
            field={itemField}
            value={item}
            search={search}
            getRecordHref={getRecordHref}
          />
          <button
            type="button"
            data-slot="tag-remove"
            aria-label={`Remove: ${name} ${index + 1}`}
            onClick={() => remove(index)}
          >
            <RemoveIcon />
          </button>
        </span>
      ))}
      <RelationEditor
        {...props}
        field={itemField}
        value={null}
        onChange={add}
        placeholder="Add…"
      />
    </div>
  );
};
