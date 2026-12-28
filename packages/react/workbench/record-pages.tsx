import { type ReactElement, useState } from "react";
import { fail, throwIfError } from "@binder/utils";
import type { FieldChangesetInput, Fieldset } from "@binder/repo/model";
import {
  createRecordDraft,
  type FieldEditorProps,
  RecordEditor,
  type RecordEditorOptions,
  TransactionEditor,
  useChoiceEditor,
  validateDraft,
} from "../src/index.ts";
import { Case, Opened } from "./case.tsx";
import { mockSearch } from "./fixtures.ts";
import {
  mockDataSource,
  mockProposal,
  mockSchema,
  mockTask,
} from "./record-fixtures.ts";

const RecordExample = ({
  input,
  base,
  readOnly,
  ...options
}: RecordEditorOptions & {
  input: FieldChangesetInput;
  base?: Fieldset;
  readOnly?: boolean;
}): ReactElement => {
  const [draft, setDraft] = useState(() =>
    throwIfError(createRecordDraft(mockSchema, input, base)),
  );
  return (
    <RecordEditor
      schema={mockSchema}
      draft={draft}
      onChange={setDraft}
      errors={validateDraft(mockSchema, draft)}
      readOnly={readOnly}
      search={mockSearch}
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
          disabled={props.readOnly}
          onClick={() => select(key)}
          className="border border-line px-3 py-1 first:rounded-l-md last:rounded-r-md aria-pressed:bg-accent aria-pressed:text-white"
        >
          {name}
        </button>
      ))}
    </div>
  );
};

export const RecordPage = (): ReactElement => (
  <>
    <Case title="New and stored" mobile dark>
      <RecordExample input={{ type: "Task" }} />
      <RecordExample input={{ $ref: "write-copy" }} base={mockTask} />
    </Case>
    <Case title="Changed values">
      <Opened selector="summary">
        <RecordExample
          input={{ $ref: "write-copy", title: "Write and check the copy" }}
          base={mockTask}
        />
      </Opened>
      <RecordExample
        input={{ $ref: "write-copy", status: "complete", due: null }}
        base={mockTask}
      />
    </Case>
    <Case title="Read-only and custom field">
      <RecordExample input={{ $ref: "write-copy" }} base={mockTask} readOnly />
      <RecordExample
        input={{ $ref: "write-copy" }}
        base={mockTask}
        fieldEditors={{ status: StatusSteps }}
      />
    </Case>
  </>
);

export const TransactionPage = (): ReactElement => (
  <>
    <Case title="Proposal" mobile dark>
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
    <Case title="Proposal that cannot open">
      <TransactionEditor
        dataSource={mockDataSource}
        proposal={{ records: [{ $ref: "missing", title: "New title" }] }}
      />
    </Case>
  </>
);
