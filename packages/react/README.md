# @binder.do/react

Headless React editors for Binder fields. The components have no styles, and each one is built on a hook that you can use with your own markup.

Status: the package is private and has no build yet. Only this repository can import it. A record editor and a transaction editor are planned.

## Edit a field

`Field` renders the label, description, editor and errors of one field. The host owns the value.

```tsx
import { Field, validateField } from "@binder.do/react";

<Field
  field={schema.fields.status}
  attrs={{ required: true }}
  value={value}
  onChange={setValue}
  errors={validateField(schema.fields.status, value, { required: true })}
/>;
```

- `onChange` receives `null` when the field has no value.
- Text that does not fit the data type, such as `12a` for an integer, stays visible. `onChange` receives the written text, and `validateField` reports it. Do not save a value that has errors.
- `validateField` checks one value. The repository also checks rules that need the rest of the record or the stored data, such as `when` and `unique`.
- `search` finds records for relation fields. `KnowledgeGraph.search` fits. Without it, the user types a record key or UID.
- `readOnly` shows the value without a way to change it. Fields with `userReadonly`, and the `seqId` and `uid` data types, are always read-only in `Field` and `FieldEditor`.

`FieldEditor` renders only the editor. Use it when the host has its own label and error layout.

## Editors

Each component has a hook with the same name, such as `useTextEditor` for `TextEditor`.

- **`TextEditor`:** text, numbers, dates, periods, URIs, queries and ids.
- **`ChoiceEditor`:** `option` and `boolean`.
- **`RelationEditor`:** `relation`.
- **`ListEditor`:** any field with `allowMultiple`.

Date and time fields show local time and store UTC.

The relation editor keeps the attributes of a link, such as a role, until the user picks another record. It does not edit them. Without `search`, any change to the typed reference removes them.

## Customize

- **Style:** every part has a `data-slot` attribute, such as `data-slot="field-label"`. `workbench/styles.css` is an example.
- **Replace an editor:** pass `editors` with components by data type. Each component receives `FieldEditorProps` and must respect `readOnly`. In a field with several values, the component edits each value.

```tsx
<Field {...props} editors={{ option: StatusButtons }} />
```

## Preview and review

`bun run dev` serves the workbench at `/ui`. It shows each editor in its important states with sample data.

`bun run visual:capture` captures every workbench case into `snapshots/`. Git shows which cases look different. Review the images before you commit them. Take snapshots on macOS, because fonts render differently on other systems. Install the browser once with `bunx playwright install chromium-headless-shell`.
