import { type ReactElement, useRef } from "react";
import type { FieldDef } from "@binder/repo/model";
import {
  type FieldEditorProps,
  getControlProps,
  getItems,
  getLabelProps,
} from "./editor.ts";
import { validateField } from "./validate-field.ts";
import { useView } from "./view.ts";

export const isTagField = (field: FieldDef): boolean =>
  field.dataType === "plaintext" &&
  field.allowMultiple === true &&
  field.plaintextFormat === "identifier";

type TagView = { tags: string[]; text: string };

const getAllTags = ({ tags, text }: TagView): string[] => {
  const written = text.split(",").map((tag) => tag.trim());
  return [...new Set([...tags, ...written.filter(Boolean)])];
};

export type TagEditorState = {
  tags: string[];
  /** Text in the input. It is part of the value while the user types it. */
  text: string;
  setText: (text: string) => void;
  /** Turns the text into tags. A comma separates several tags. */
  addText: () => void;
  remove: (tag: string) => void;
};

export const useTagEditor = (props: FieldEditorProps): TagEditorState => {
  const [view, setView] = useView<TagView>(
    props,
    (value) => ({ tags: [...new Set(getItems(value).map(String))], text: "" }),
    (next) => {
      const tags = getAllTags(next);
      return tags.length > 0 ? tags : null;
    },
  );
  return {
    ...view,
    setText: (text) => setView({ ...view, text }),
    addText: () => setView({ tags: getAllTags(view), text: "" }),
    remove: (tag) =>
      setView({ ...view, tags: view.tags.filter((it) => it !== tag) }),
  };
};

export const TagEditor = (props: FieldEditorProps): ReactElement => {
  const { field, attrs, readOnly } = props;
  const { tags, text, setText, addText, remove } = useTagEditor(props);
  const input = useRef<HTMLInputElement>(null);
  const itemField = { ...field, allowMultiple: false };

  return (
    <div
      data-slot="tags"
      {...(readOnly && { role: "group", ...getLabelProps(props) })}
    >
      {tags.map((tag) => (
        <span
          key={tag}
          data-slot="tag"
          data-invalid={
            validateField(itemField, tag, attrs).length > 0 || undefined
          }
        >
          {tag}
          {!readOnly && (
            <button
              type="button"
              data-slot="tag-remove"
              aria-label={`Remove: ${tag}`}
              onClick={() => {
                remove(tag);
                input.current?.focus();
              }}
            >
              ×
            </button>
          )}
        </span>
      ))}
      {readOnly && tags.length === 0 && (
        <span data-slot="list-empty">No values</span>
      )}
      {!readOnly && (
        <input
          {...getControlProps(props)}
          ref={input}
          data-slot="tag-input"
          autoComplete="off"
          placeholder="Add…"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            // Enter would submit the form around the editor.
            event.preventDefault();
            addText();
          }}
        />
      )}
    </div>
  );
};
