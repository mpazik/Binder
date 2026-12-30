# @binder.do/react

Headless React editors for Binder fields, records and transactions.

The record browser of `binder http` uses this package. The API can change before version 1.0.

## Install

```sh
npm install @binder.do/react react react-dom
```

The package needs React 19 and a bundler, such as Vite. Use the same version as `@binder.do/cli`.

## Edit records

`TransactionEditor` shows one or more changes for review and saves them together when the user presses Save.

```tsx
import { createHttpDataSource, TransactionEditor } from "@binder.do/react";
import "@binder.do/react/styles.css";

<TransactionEditor
  dataSource={createHttpDataSource()}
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

For an empty form, pass only the type: `{ type: "Task" }`. Use `onUnsavedChange` to ask the user before you close an editor with unsaved changes.

`createHttpDataSource` connects to the `binder http` server of the page, or to the URL that you pass. For another backend, implement the `DataSource` type.

## Review a stage

A stage is a transaction that is prepared but not saved to the workspace. Pass `stage` instead of `proposal` to review, correct and apply it:

```tsx
<TransactionEditor
  dataSource={createHttpDataSource()}
  stage={createHttpStage("travel")}
  onSaved={close}
/>
```

## Use your own layout

To add your own title, message and actions, call `useTransactionEditor` and show its state with `TransactionPlaceholder`, `TransactionChanges` and `TransactionError`.

## Show or edit a part

- **A saved transaction:** `TransactionDisplay` shows what it changed.
- **One record:** `FieldsetDisplay` shows it as text, and `FieldsetEditor` as a form.
- **One field:** `FieldDisplay` shows the value, and `Field` edits it with a label and errors. Use `FieldEditor` for the input only.
- **Linked records:** `RelationDisplay` shows them as links.

## Change the look

The components work without the stylesheet. Each part has a `data-slot` attribute for your own CSS.

To adapt the default look, set the variables of `@binder.do/react/styles.css` on `:root`, because lists open at the end of the body. Colors follow the `color-scheme` of the page:

```css
:root {
  color-scheme: light dark;
  --binder-text: var(--your-text-color);
}
```

To replace an input, pass your component in `editors` by data type, or in `fieldEditors` by field key. Hooks such as `useChoiceEditor` have the behavior of the built-in inputs.

To replace how a value is shown, for example to format Markdown, pass your component in `displays` by data type.

## Develop

`bun run dev` serves a workbench at `/ui` with each component in its important states.

After a UI change, run `bun run visual:capture` on macOS and review the changed images in `snapshots/`. Install the browser once with `bunx playwright install chromium-headless-shell`.

From [Base UI](https://base-ui.com), import only `autocomplete` and `tooltip`. Pi Roam refuses the other parts.
