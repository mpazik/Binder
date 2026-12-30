import { type ReactElement, useRef } from "react";
import type { FieldDef } from "@binder/repo/model";
import {
  type FieldEditorProps,
  getControlProps,
  getItemAttributes,
  getItems,
} from "./editor.ts";
import { RemoveIcon } from "./icons.tsx";
import { validateField } from "./validate-field.ts";
import { ValueAttributes } from "./value-attributes.tsx";
import { useUnderlyingValue, useView } from "./view.ts";

export const isTagField = (field: FieldDef): boolean =>
  field.dataType === "plaintext" &&
  field.allowMultiple === true &&
  field.plaintextFormat === "identifier";

type TagView = { tags: string[]; text: string };

const getTagsWithTypedText = ({ tags, text }: TagView): string[] => {
  const written = text.split(",").map((tag) => tag.trim());
  return [...new Set([...tags, ...written.filter(Boolean)])];
};

export type TagEditorState = {
  tags: string[];
  text: string;
  setText: (text: string) => void;
  splitTextIntoTags: () => void;
  remove: (tag: string) => void;
};

export const useTagEditor = (editorProps: FieldEditorProps): TagEditorState => {
  const props = useUnderlyingValue(editorProps);
  const [view, setView] = useView<TagView>(
    props,
    (value) => ({ tags: [...new Set(getItems(value).map(String))], text: "" }),
    (next) => {
      const tags = getTagsWithTypedText(next);
      return tags.length > 0 ? tags : null;
    },
  );
  return {
    ...view,
    setText: (text) => setView({ ...view, text }),
    splitTextIntoTags: () =>
      setView({ tags: getTagsWithTypedText(view), text: "" }),
    remove: (tag) =>
      setView({ ...view, tags: view.tags.filter((it) => it !== tag) }),
  };
};

export const TagEditor = (props: FieldEditorProps): ReactElement => {
  const { field, attrs } = props;
  const { tags, text, setText, splitTextIntoTags, remove } =
    useTagEditor(props);
  const input = useRef<HTMLInputElement>(null);
  const itemField = { ...field, allowMultiple: false };

  return (
    <div data-slot="binder-tags">
      {tags.map((tag) => (
        <span
          key={tag}
          data-slot="binder-tag"
          data-invalid={
            validateField(itemField, tag, attrs).length > 0 || undefined
          }
        >
          {tag}
          <ValueAttributes attributes={getItemAttributes(props.value, tag)} />
          <button
            type="button"
            data-slot="binder-tag-remove"
            aria-label={`Remove: ${tag}`}
            onClick={() => {
              remove(tag);
              input.current?.focus();
            }}
          >
            <RemoveIcon />
          </button>
        </span>
      ))}
      <input
        {...getControlProps(props)}
        ref={input}
        data-slot="binder-tag-input"
        autoComplete="off"
        placeholder="Add…"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          splitTextIntoTags();
        }}
      />
    </div>
  );
};
