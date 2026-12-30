import { type ReactElement, useEffect, useRef, useState } from "react";
import { createError, fail, ok, throwIfError } from "@binder/utils";
import type {
  FieldChangesetInput,
  FieldKey,
  Fieldset,
} from "@binder/repo/model";
import {
  createRecordDraft,
  type FieldDisplayProps,
  type FieldEditorProps,
  FieldsetDisplay,
  FieldsetEditor,
  type FieldsetEditorOptions,
  isEditorLoaded,
  type RecordItemProps,
  TransactionChanges,
  TransactionDisplay,
  TransactionEditor,
  TransactionError,
  TransactionPlaceholder,
  useChoiceEditor,
  useTransactionEditor,
  validateDraft,
} from "../src/index.ts";
import { Case } from "./case.tsx";
import { mockSearch } from "./fixtures.ts";
import {
  mockDataSource,
  mockLinkedSearch,
  mockMixedStage,
  mockNotesTransaction,
  mockProject,
  mockProposal,
  mockSchema,
  mockStage,
  mockStoredSearch,
  mockTask,
  mockTransaction,
} from "./record-fixtures.ts";

const EditorExample = ({
  input,
  base,
  ...options
}: FieldsetEditorOptions & {
  input: FieldChangesetInput;
  base?: Fieldset;
  fields?: FieldKey[];
}): ReactElement => {
  const [draft, setDraft] = useState(() =>
    throwIfError(createRecordDraft(mockSchema, input, base)),
  );
  return (
    <FieldsetEditor
      schema={mockSchema}
      draft={draft}
      onChange={setDraft}
      errors={validateDraft(mockSchema, draft)}
      search={mockLinkedSearch}
      {...options}
    />
  );
};

const StatusSteps = (props: FieldEditorProps) => {
  const { choices, selected, select } = useChoiceEditor(props);
  return (
    <div role="group" aria-labelledby={props["aria-labelledby"]}>
      {choices.map(({ key, name }) => (
        <button
          key={key}
          type="button"
          aria-pressed={key === selected}
          onClick={() => select(key)}
          className="border border-line px-3 py-1 first:rounded-l-md last:rounded-r-md aria-pressed:bg-accent aria-pressed:text-white"
        >
          {name}
        </button>
      ))}
    </div>
  );
};

const TaskItem = ({ record, label, href }: RecordItemProps) => (
  <span className="flex flex-wrap items-baseline gap-x-2">
    <a href={href}>{label}</a>
    <span className="text-xs opacity-60">{String(record.status)}</span>
  </span>
);

const FormattedNotes = ({ value }: Omit<FieldDisplayProps, "displays">) => (
  <div>
    {String(value)
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => (
        <p
          key={line}
          className={
            line.startsWith("#")
              ? "font-semibold"
              : line.startsWith("-")
                ? "ml-4 list-item list-disc"
                : undefined
          }
        >
          {line.replace(/^(#+|-) /, "").replaceAll("**", "")}
        </p>
      ))}
  </div>
);

const linkOptions = {
  search: mockSearch,
  getRecordHref: (ref: string) => `#${ref}`,
};

const mockAttributedTask: Fieldset = {
  ...mockTask,
  status: ["active", { since: "May" }],
  due: ["2024-03-25", { note: "estimate" }],
  labels: [["content", { source: "import" }], "launch"],
  owner: ["0aaaaaaaaaa", { role: "lead" }],
};

export const FieldsetPage = (): ReactElement => (
  <>
    <Case title="Editor" wide mobile dark>
      <EditorExample input={{ type: "Task" }} />
      <EditorExample input={{ $ref: "write-copy" }} base={mockTask} />
    </Case>
    <Case title="Display" mobile dark>
      <FieldsetDisplay schema={mockSchema} values={mockTask} {...linkOptions} />
      <FieldsetDisplay
        schema={mockSchema}
        values={{ type: "Task", title: "Only a title" }}
        showEmpty
      />
    </Case>
    <Case title="Linked records" mobile dark>
      <EditorExample
        input={{ $ref: "launch" }}
        base={mockProject}
        getRecordHref={linkOptions.getRecordHref}
      />
      <EditorExample
        input={{ $ref: "launch" }}
        base={mockProject}
        getRecordHref={linkOptions.getRecordHref}
        recordItems={{ Task: TaskItem }}
        relationLayouts={{ members: "block" }}
      />
      <FieldsetDisplay
        schema={mockSchema}
        values={mockProject}
        {...linkOptions}
        search={mockLinkedSearch}
        recordItems={{ Task: TaskItem }}
        relationLayouts={{ tasks: "inline" }}
      />
    </Case>
    <Case title="Values with attributes" wide mobile>
      <EditorExample
        input={{ $ref: "write-copy", status: "complete" }}
        base={mockAttributedTask}
      />
      <FieldsetDisplay
        schema={mockSchema}
        values={mockAttributedTask}
        {...linkOptions}
      />
    </Case>
    <Case title="Picked fields">
      <EditorExample
        input={{ $ref: "write-copy" }}
        base={mockTask}
        fields={["due", "title"]}
      />
      <EditorExample
        input={{ $ref: "write-copy", status: "draft" }}
        base={mockTask}
        fields={["due", "title"]}
      />
      <FieldsetDisplay
        schema={mockSchema}
        values={mockTask}
        fields={["due", "title"]}
      />
    </Case>
    <Case title="Changed values" wide>
      <EditorExample
        input={{ $ref: "write-copy", title: "Write and check the copy" }}
        base={mockTask}
      />
      <EditorExample
        input={{ $ref: "write-copy", status: "complete", due: null }}
        base={mockTask}
      />
    </Case>
    <Case title="Custom field">
      <EditorExample
        input={{ $ref: "write-copy" }}
        base={mockTask}
        fieldEditors={{ status: StatusSteps }}
      />
    </Case>
  </>
);

const SavedExample = (): ReactElement => {
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const timer = setInterval(() => {
      const save = container.current?.querySelector<HTMLElement>(
        '[data-slot="binder-save"]',
      );
      if (!save) return;
      clearInterval(timer);
      save.click();
    }, 20);
    return () => clearInterval(timer);
  }, []);
  return (
    <div ref={container}>
      <TransactionEditor
        dataSource={{
          ...mockDataSource,
          transact: async () =>
            ok({
              warnings: [
                createError(
                  "file-failed",
                  "Cannot write tasks/write-copy.md.",
                  {
                    suggestion: "Check that the folder is writable.",
                  },
                ),
              ],
            }),
        }}
        proposal={{ records: [{ $ref: "write-copy", status: "draft" }] }}
      />
    </div>
  );
};

const OwnLayoutExample = ({
  openRecord,
}: {
  openRecord: number | null;
}): ReactElement => {
  const [record, setRecord] = useState(openRecord);
  const editor = useTransactionEditor({
    dataSource: mockDataSource,
    stage: mockMixedStage,
    stageWording: {
      name: "draft",
      resolveConflict: "Press Done to keep the value of the draft.",
    },
  });
  if (!isEditorLoaded(editor))
    return <TransactionPlaceholder editor={editor} />;
  return (
    <div className="space-y-4">
      <TransactionChanges
        editor={editor}
        editing={{
          record,
          onEdit: setRecord,
          onDone: () => {
            setRecord(null);
            void editor.save();
          },
        }}
      />
      <TransactionError editor={editor} />
    </div>
  );
};

export const TransactionPage = (): ReactElement => (
  <>
    <Case title="Proposal" wide mobile dark>
      <TransactionEditor dataSource={mockDataSource} proposal={mockProposal} />
    </Case>
    <Case title="Manual entry and failed save">
      <TransactionEditor
        dataSource={mockDataSource}
        proposal={{ records: [{ type: "Task" }] }}
      />
      <TransactionEditor
        dataSource={{
          ...mockDataSource,
          transact: async () =>
            fail("connection-failed", "The server does not respond"),
        }}
        proposal={{
          records: [{ $ref: "write-copy", title: "Try to save this" }],
        }}
      />
    </Case>
    <Case title="Saved with a warning">
      <SavedExample />
    </Case>
    <Case title="Saved transaction" wide mobile dark>
      <TransactionDisplay
        transaction={mockTransaction}
        dataSource={{ ...mockDataSource, search: mockStoredSearch }}
        getRecordHref={linkOptions.getRecordHref}
      />
    </Case>
    <Case title="Saved transaction with rewritten notes" wide mobile>
      <TransactionDisplay
        transaction={mockNotesTransaction}
        dataSource={{ ...mockDataSource, search: mockStoredSearch }}
        displays={{ richtext: FormattedNotes }}
      />
    </Case>
    <Case title="Stage" wide mobile dark>
      <TransactionEditor dataSource={mockDataSource} stage={mockStage} />
    </Case>
    <Case title="Stage with a conflict and configuration" wide mobile dark>
      <TransactionEditor dataSource={mockDataSource} stage={mockMixedStage} />
    </Case>
    <Case title="Stage in the layout of a host" mobile dark>
      <OwnLayoutExample openRecord={null} />
      <OwnLayoutExample openRecord={0} />
    </Case>
    <Case title="Stage that cannot open" wide>
      <TransactionEditor
        dataSource={mockDataSource}
        stage={{
          ...mockStage,
          read: async () =>
            ok({
              hash: "00f17dd78d71b549",
              author: "agent",
              records: [{ $ref: "missing", title: "New title" }],
            }),
        }}
      />
    </Case>
    <Case title="Proposal that cannot open">
      <TransactionEditor
        dataSource={mockDataSource}
        proposal={{ records: [{ $ref: "missing", title: "New title" }] }}
      />
    </Case>
  </>
);
