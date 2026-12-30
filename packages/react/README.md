# @binder.do/react

Headless React editors for Binder fields, records and transactions.

The record browser of `binder http` uses this package. The API can change before version 1.0.

## Install

```sh
npm install @binder.do/react react react-dom
```

The package needs React 19 and a bundler, such as Vite. Use the same version as `@binder.do/cli`: both packages are released together.

## Edit a transaction

`TransactionEditor` edits one or more records and saves them together. It writes only when the user presses Save.

```tsx
import { TransactionEditor } from "@binder.do/react";
import "@binder.do/react/styles.css";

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
- The message and the Save button appear when there is something to save.
- Each record is shown in one of two modes:
  - **Review** lists only what changes: the stored value and the new one, and required fields that are missing. A list shows only the removed and the added items. A record with proposed values starts in this mode.
  - **Form** shows all fields. The user opens it with Edit. It also opens when a save finds an error. A record without proposed values, such as `{ type: "Task" }`, is always a form.
- A deletion shows the name of the record. The user can show its values.
- The editor loads the proposal once. To show another one, change the React `key`.
- Records can link to other records of the same transaction by key.
- Before a save, the editor reads the stored records again. If someone changed the same field, or a new record has a key that is in use, it saves nothing and marks the field. When any transaction arrives between this check and the save, the editor checks again.
- When the answer to a save is lost, the editor sends the same transaction again. It is saved at most once. If the server still does not answer, the records stay locked until the user presses Try again.
- After a save, the editor shows `warnings`, such as a file that could not be written. `onSaved` receives them too. Keep the editor open when there are any, or show them yourself.
- `onUnsavedChange` tells you what the user would lose if you close the editor. It receives `edited` after a change, `unconfirmed` while the answer to a save is missing, and `null` when nothing is lost. An untouched proposal and changes that the user has undone count as nothing. Ask the user before you close an editor with unsaved changes.
- An invalid proposal does not open. The editor shows the reason.
- A proposed change to a list must name a linked record as it is stored. For a `KnowledgeGraph`, that is the UID.

Use `useTransactionEditor` for your own layout.

## Edit a stage

A stage is a transaction that is prepared but not saved to the workspace. To review, correct and apply an existing one, pass `stage` instead of `proposal`:

```tsx
import {
  createHttpDataSource,
  createHttpStage,
  TransactionEditor,
} from "@binder.do/react";

<TransactionEditor
  dataSource={createHttpDataSource()}
  stage={createHttpStage("travel")}
  onSaved={close}
/>;
```

- **Save to stage** stores the edits in the stage. The workspace does not change.
- **Apply** saves the stage to the workspace as one transaction. It is blocked while there are unsaved edits, so it never saves an edit by accident.
- **Remove from stage** takes the changes of one record, or one configuration change, out of the stage with the next save. For a staged delete, the links that the delete would remove also stay. A field that a staged record uses can only be removed together with that record.
- **Discard stage** asks first, then removes the whole stage.
- Configuration changes of the stage are always listed. The user can remove them, but not edit them.
- When the workspace changed a staged field, Apply is blocked and the field is named. Save to the stage again to keep the staged value, or undo the change to use the workspace value.
- When someone else changed the stage, nothing is saved, applied or discarded. The user reviews the new version first.
- When the answer to Apply is lost, the user can try again. The stage is applied at most once. If the stage is gone by then, the editor says that the result is not known.
- When someone deleted a record or a field that the stage changes, the stage cannot open. The user can remove these changes or discard the stage.
- `onSaved` is called after Apply, `onStaged` after a save to the stage, and `onDiscarded` after the stage was removed.

`createHttpStage` takes the URL of another server as its second argument. For another backend, implement `StageSource`. The comments of this type describe the errors that the editor expects.

## Edit or show a fieldset

A fieldset is the set of fields and values of one record. Two components work with it:

- **`FieldsetEditor`** shows a form. It edits one draft that the host owns, without a data source. Create the draft with `createRecordDraft`.
- **`FieldsetDisplay`** shows text. Use it when the user only reads. It never contains form controls.

```tsx
import { FieldsetDisplay } from "@binder.do/react";

<FieldsetDisplay
  schema={schema}
  values={record}
  fields={["title", "status", "owner"]}
  search={dataSource.search}
  getRecordHref={(uidOrKey) => `/records/${uidOrKey}`}
/>;
```

- `fields` picks the fields to show and their order. Without it, all fields of the type are shown. `TransactionEditor` takes the fields by record type, such as `fields={{ Task: ["title", "status"] }}`. They limit the form, and the review shows them also when they do not change.
- The field that names the record, `title` or `name`, comes first unless `fields` sets another order. `FieldsetEditor` shows it as the heading.
- An editor also shows other fields that have a change or an error. The user must not save a change without seeing it.
- At the end of a form, Add field lists the other fields of the schema that the user can set. With `fields`, it is left out.
- `FieldsetDisplay` leaves out empty fields. To show them, pass `showEmpty`. A list that is stored on the linked records is always shown, because only a search finds out if it is empty.
- `search` finds the titles of linked records. Without it, their UID or key is shown, and lists that are stored on the linked records are left out.
- `getRecordHref` makes linked records into links.
- Dates use the locale of the browser. Rich text is shown as written.

## Show linked records

`RelationDisplay` shows the value of a relation field. The fieldset and transaction components use it too.

```tsx
import { RelationDisplay, type RecordItemProps } from "@binder.do/react";

const TaskItem = ({ record, label, href }: RecordItemProps) => (
  <>
    <a href={href}>{label}</a> {String(record.status)}
  </>
);

<RelationDisplay
  field={schema.fields.tasks}
  relatedTo={project.uid}
  search={dataSource.search}
  layout="block"
  item={TaskItem}
/>;
```

- `value` is the stored value. For a list that Binder stores on the linked records, such as the tasks of a project, pass `relatedTo` with the UID of this record instead. A form can set such a list only on a new record.
- `layout` is `inline`, small chips that wrap, or `block`, one row for each record. Lists with `relatedTo` are blocks by default. All others are inline.
- `item` shows one record. By default, that is its title as a link. It receives the complete record, its `label`, its `href` and the `linkAttributes`, such as a role. A record that is not found is shown by its UID or key, without `item`.
- The list shows 20 records at first. Show more adds the next 20.

In a form, choose the component by the type of the linked record and the layout by field key. The editor of a list uses both, and adds a button that removes the record. The editor of a single link always shows the title.

```tsx
<TransactionEditor
  {...props}
  recordItems={{ Task: TaskItem }}
  relationLayouts={{ members: "block" }}
/>
```

## Data source

A `DataSource` connects the editor to a backend with five functions: `getRecordSchema`, `fetchEntity`, `search`, `getVersion` and `transact`. The backend sets the author.

`transact` must save only when `previous` is still the latest transaction. Otherwise two people can overwrite each other. The comments of the `DataSource` type describe the errors that the editor expects.

For `binder http`, use `createHttpDataSource()`. It calls the server that served the page. To call another server, pass its URL, such as `createHttpDataSource("http://127.0.0.1:4000")`. That server must allow requests from other origins.

This one uses the `kg` of `openWorkspace` directly:

```ts
import {
  type DataSource,
  type ErrorObject,
  isErr,
  ok,
} from "@binder.do/react";

const dataSource: DataSource = {
  getRecordSchema: kg.getRecordSchema,
  fetchEntity: (ref) => kg.fetchEntity(ref),
  search: (query) => kg.search(query),
  getVersion: async () => {
    const version = await kg.version();
    return isErr(version) ? version : ok(version.data.hash);
  },
  transact: async ({ previous, ...input }) => {
    const warnings: ErrorObject[] = [];
    const result = await kg.update(
      { author: "kim", ...input },
      { previous, onSubscriberError: (error) => warnings.push(error) },
    );
    return isErr(result) ? result : ok({ warnings });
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
- `validateField` checks one value. Pass the schema as the fourth argument to also check the attributes of the value. The repository also checks rules that need the rest of the record or the stored data, such as `when` and `unique`.
- `search` finds records for relation fields. `KnowledgeGraph.search` fits. Without it, the user types a record key or UID.
- `readOnly` shows the value as text. Fields with `userReadonly`, and the `seqId` and `uid` data types, are always shown as text.
- The description opens when the user points at the label or reaches the field with Tab.

`FieldEditor` renders only the editor. Use it when the host has its own label and error layout. `FieldDisplay` renders only the value as text.

## Editors

Each component has a hook with the same name, such as `useTextEditor` for `TextEditor`, unless noted.

- **`TextEditor`:** text, numbers, dates, periods, URIs and ids. Edit `object` fields such as `properties` and `query` fields as JSON.
- **`ChoiceEditor`:** `option` and `boolean`.
- **`RelationEditor`:** `relation`.
- **`MultiChoiceEditor`:** `option` with `allowMultiple` and up to seven options, as checkboxes.
- **`TagEditor`:** `plaintext` with `allowMultiple` and the `identifier` format, as tags. The typed text is part of the value. Enter turns it into a tag.
- **`RelationListEditor`:** `relation` with `allowMultiple`, as linked records with a search. It has no hook and cannot change the order. Without `search`, `ListEditor` edits the references.
- **`ListEditor`:** any other field with `allowMultiple`, as rows that the user can reorder.

Date and time fields show local time and store UTC.

Every editor shows the attributes of a value, such as the role of a link, and does not edit them. A changed value loses its attributes, and an editor restores them when the user changes the value back. The other values of a list keep theirs. Your own editor gets a value with attributes as the pair `[value, attributes]`. The hooks of the built-in editors handle it.

## Customize

- **Colors and sizes:** `@binder.do/react/styles.css` is the default look. It follows the `color-scheme` of the page, and the font is inherited. Set `color-scheme` in your CSS: some production builds, such as those of Vite, ignore a value from a `<meta>` tag or a `style` attribute. Set the variables of the stylesheet on `:root`:

  ```css
  :root {
    color-scheme: light dark;
    --binder-text: var(--your-text-color);
    --binder-font-size: 1rem;
    --binder-line-height: 1.5rem;
  }
  ```

  Lists and descriptions open at the end of the body, so variables on another element do not reach them. `--binder-line-height` must be a length, not a plain number.

- **Own style:** the components work without the stylesheet. Every part has a `data-slot` attribute that starts with `binder-`, such as `data-slot="binder-field-label"`. The stylesheet does not style your own components inside a form.
- **Replace an editor:** pass `editors` with components by data type. Each component receives `FieldEditorProps`. In a field with several values, the component edits each value.

- **Replace the editor of one field:** pass `fieldEditors` with components by field key to `FieldsetEditor` or `TransactionEditor`. The component edits the whole value.

```tsx
<TransactionEditor
  {...props}
  editors={{ option: OptionButtons }}
  fieldEditors={{ status: StatusSteps }}
/>
```

## Develop this package

Other packages of this repository import the source of this package, so you need a build only to publish. `bun run build` writes it to `dist`. The build includes the code and types of `@binder/repo` and `@binder/utils`, which are not on npm. It fails when the output imports a package that is not a dependency.

The record search and the descriptions use [Base UI](https://base-ui.com). Import only its `autocomplete` and `tooltip` parts. Pi Roam shares these with its plugins and refuses parts that it does not share, such as `combobox` and `select`.

`bun run dev` serves the workbench at `/ui`. It shows each editor in its important states with sample data.

`bun run visual:capture` captures every workbench case into `snapshots/`. Git shows which cases look different. Review the images before you commit them. Take snapshots on macOS, because fonts render differently on other systems. Install the browser once with `bunx playwright install chromium-headless-shell`.
