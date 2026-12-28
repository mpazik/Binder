# @binder.do/react

Headless React editors for Binder fields, records and transactions.

Status: the package is private and has no build yet. Only this repository can import it. The record browser of `binder http` uses it.

## Edit a transaction

`TransactionEditor` edits one or more records and saves them together. It writes only when the user presses Save.

```tsx
import { TransactionEditor } from "@binder.do/react";

<TransactionEditor
  dataSource={dataSource}
  proposal={{
    records: [
      { type: "Person", key: "kim", title: "Kim Lee" },
      { $ref: "write-copy", owner: "kim" },
      { $ref: "old-banner", $delete: true },
    ],
  }}
  onSaved={close}
/>;
```

- `proposal` uses the format of transaction input. For manual entry, pass `{ records: [{ type: "Task" }] }` or `{ records: [{ $ref: "write-copy" }] }`.
- The editor loads the proposal once. To show another one, change the React `key`.
- Records can link to new records of the same transaction by key.
- Before a save, the editor reads the stored records again. If someone changed the same field, or a new record has a key that is in use, it saves nothing and marks the field. A change that arrives between this check and the save is not detected.
- Lists that Binder stores on the linked records, such as the tasks of a project, can be set only on a new record. A stored record does not show them. Change the link on the other record instead.
- An invalid proposal does not open. The editor shows the reason.
- A proposed change to a list must name a linked record as it is stored. For a `KnowledgeGraph`, that is the UID.

Use `useTransactionEditor` for your own layout. `RecordEditor` edits one draft that the host owns, without a data source.

### Data source

A `DataSource` connects the editor to a backend with four functions: `getRecordSchema`, `fetchEntity`, `search` and `transact`. The backend sets the author.

For `binder http`, use `createHttpDataSource()`. It calls the server that served the page. To call another server, pass its URL, such as `createHttpDataSource("http://127.0.0.1:4000")`. That server must allow requests from other origins.

This one uses a `KnowledgeGraph` directly:

```ts
const dataSource: DataSource = {
  getRecordSchema: kg.getRecordSchema,
  fetchEntity: (ref) => kg.fetchEntity(ref),
  search: (query) => kg.search(query),
  transact: async (input) => {
    const result = await kg.update({ author: "kim", ...input });
    return isErr(result) ? result : okVoid;
  },
};
```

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
- **`MultiChoiceEditor`:** `option` with `allowMultiple` and up to seven options, as checkboxes.
- **`TagEditor`:** `plaintext` with `allowMultiple` and the `identifier` format, as tags. The typed text is part of the value. Enter turns it into a tag.
- **`ListEditor`:** any other field with `allowMultiple`, as rows that the user can reorder.

Date and time fields show local time and store UTC.

The relation editor keeps the attributes of a link, such as a role, until the user picks another record. It does not edit them. Without `search`, any change to the typed reference removes them.

## Customize

- **Style:** every part has a `data-slot` attribute, such as `data-slot="field-label"`. `workbench/styles.css` is an example.
- **Replace an editor:** pass `editors` with components by data type. Each component receives `FieldEditorProps` and must respect `readOnly`. In a field with several values, the component edits each value.

- **Replace the editor of one field:** pass `fieldEditors` with components by field key to `RecordEditor` or `TransactionEditor`. The component edits the whole value.

```tsx
<TransactionEditor
  {...props}
  editors={{ option: OptionButtons }}
  fieldEditors={{ status: StatusSteps }}
/>
```

## Preview and review

`bun run dev` serves the workbench at `/ui`. It shows each editor in its important states with sample data.

`bun run visual:capture` captures every workbench case into `snapshots/`. Git shows which cases look different. Review the images before you commit them. Take snapshots on macOS, because fonts render differently on other systems. Install the browser once with `bunx playwright install chromium-headless-shell`.
