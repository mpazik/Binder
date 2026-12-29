import { type ReactElement, useRef } from "react";
import {
  type FieldValue,
  getDisplayName,
  getRelationRef,
} from "@binder/repo/model";
import {
  type FieldEditorProps,
  getItems,
  type RecordSearch,
} from "./editor.ts";
import { RemoveIcon } from "./icons.tsx";
import { useLinkedRecords } from "./linked-record.ts";
import { LinkedRecordItem } from "./relation-display.tsx";
import { RelationEditor } from "./relation-editor.tsx";

export const RelationListEditor = (
  props: FieldEditorProps & { search: RecordSearch },
): ReactElement => {
  const { field, value, onChange, search, getRecordHref, recordItems } = props;
  const container = useRef<HTMLDivElement>(null);
  const items = getItems(value);
  const records = useLinkedRecords(
    items.flatMap((item) => getRelationRef(item) ?? []),
    search,
  );
  const name = props["aria-label"] ?? getDisplayName(field);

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
    <div
      ref={container}
      data-slot="binder-tags"
      data-layout={props.relationLayouts?.[field.key]}
    >
      {items.map((item, index) => (
        <span key={getRelationRef(item) ?? index} data-slot="binder-tag">
          <LinkedRecordItem
            link={item}
            record={records.get(getRelationRef(item) ?? "")}
            getRecordHref={getRecordHref}
            recordItems={recordItems}
          />
          <button
            type="button"
            data-slot="binder-tag-remove"
            aria-label={`Remove: ${name} ${index + 1}`}
            onClick={() => remove(index)}
          >
            <RemoveIcon />
          </button>
        </span>
      ))}
      <RelationEditor
        {...props}
        field={{ ...field, allowMultiple: false }}
        value={null}
        onChange={add}
        placeholder="Add…"
      />
    </div>
  );
};
