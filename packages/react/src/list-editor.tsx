import {
  type ComponentType,
  type ReactElement,
  useLayoutEffect,
  useRef,
} from "react";
import {
  type FieldValue,
  getAttributes,
  getDisplayName,
} from "@binder/repo/model";
import { type FieldEditorProps, getItems, getLabelProps } from "./editor.ts";
import { AddIcon, DownIcon, RemoveIcon, UpIcon } from "./icons.tsx";
import { validateField } from "./validate-field.ts";
import { ValueAttributes } from "./value-attributes.tsx";
import { useView } from "./view.ts";

export type ListRow = { id: number; value: FieldValue; isAdded?: true };

export type ListEditorState = {
  rows: ListRow[];
  add: () => void;
  update: (index: number, value: FieldValue) => void;
  remove: (index: number) => void;
  move: (from: number, to: number) => void;
};

const toRows = (value: FieldValue): ListRow[] =>
  getItems(value).map((item, id) => ({ id, value: item }));

const fromRows = (rows: ListRow[]): FieldValue => {
  const values = rows.map(({ value }) => value).filter((it) => it !== null);
  return values.length > 0 ? values : null;
};

export const useListEditor = (props: FieldEditorProps): ListEditorState => {
  const value =
    Array.isArray(props.value) && props.value.length === 0 ? null : props.value;
  const [rows, setRows] = useView<ListRow[]>(
    { value, onChange: props.onChange },
    toRows,
    fromRows,
  );
  return {
    rows,
    add: () =>
      setRows([
        ...rows,
        {
          id: Math.max(-1, ...rows.map(({ id }) => id)) + 1,
          value: null,
          isAdded: true,
        },
      ]),
    update: (index, value) =>
      setRows(rows.map((row, i) => (i === index ? { ...row, value } : row))),
    remove: (index) => setRows(rows.filter((_, i) => i !== index)),
    move: (from, to) => {
      const row = rows[from];
      if (!row || !rows[to]) return;
      setRows(rows.toSpliced(from, 1).toSpliced(to, 0, row));
    },
  };
};

export type ListEditorProps = FieldEditorProps & {
  item: ComponentType<FieldEditorProps>;
};

export const ListEditor = ({
  item: Item,
  ...props
}: ListEditorProps): ReactElement => {
  const { rows, add, update, remove, move } = useListEditor(props);
  const { field, attrs, search, errors } = props;
  const name = props["aria-label"] ?? getDisplayName(field);
  const itemField = { ...field, allowMultiple: false };
  const itemAttrs = attrs && { ...attrs, required: false };

  const addButton = useRef<HTMLButtonElement>(null);
  // Removing a row deletes its focused button, and moving one can blur it.
  const nextFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    nextFocus.current?.focus();
    nextFocus.current = null;
  });

  return (
    <div {...getLabelProps(props)} role="group" data-slot="binder-list">
      {rows.map((row, index) => {
        const label = `${name} ${index + 1}`;
        const isAtFault =
          validateField(itemField, row.value, itemAttrs).length > 0;
        const moveButton = (direction: "up" | "down", to: number) => (
          <button
            type="button"
            data-slot="binder-list-move"
            aria-label={`Move ${direction}: ${label}`}
            // A disabled button would lose the focus at the end of the list.
            aria-disabled={!rows[to]}
            onClick={(event) => {
              if (!rows[to]) return;
              nextFocus.current = event.currentTarget;
              move(index, to);
            }}
          >
            {direction === "up" ? <UpIcon /> : <DownIcon />}
          </button>
        );
        return (
          <div key={row.id} data-slot="binder-list-row">
            <Item
              field={itemField}
              attrs={itemAttrs}
              value={row.value}
              onChange={(value) => update(index, value)}
              errors={isAtFault ? errors : undefined}
              search={search}
              getRecordHref={props.getRecordHref}
              autoFocus={row.isAdded || (props.autoFocus && index === 0)}
              aria-label={label}
              aria-describedby={props["aria-describedby"]}
            />
            <ValueAttributes attributes={getAttributes(row.value)} />
            <div data-slot="binder-list-actions">
              {moveButton("up", index - 1)}
              {moveButton("down", index + 1)}
              <button
                type="button"
                data-slot="binder-list-remove"
                aria-label={`Remove: ${label}`}
                onClick={() => {
                  nextFocus.current = addButton.current;
                  remove(index);
                }}
              >
                <RemoveIcon />
              </button>
            </div>
          </div>
        );
      })}
      <button
        ref={addButton}
        autoFocus={props.autoFocus && rows.length === 0}
        type="button"
        data-slot="binder-list-add"
        aria-label={`Add: ${name}`}
        onClick={add}
      >
        <AddIcon />
        Add
      </button>
    </div>
  );
};
