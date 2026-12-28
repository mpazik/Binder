import type { ReactElement } from "react";
import { ok } from "@binder/utils";
import type { FieldDef } from "@binder/repo/model";
import {
  type FieldEditorProps,
  useChoiceEditor,
  useTextEditor,
} from "../src/index.ts";
import { Case, Example, Opened } from "./case.tsx";
import {
  createField,
  mockFailedSearch,
  mockRecords,
  mockSearch,
} from "./fixtures.ts";
import { RecordPage, TransactionPage } from "./record-pages.tsx";
import type { WorkbenchPath } from "./registry.ts";

const title = createField("Title", "plaintext", {
  description: "Human-readable heading.",
});
const summary = createField("Summary", "richtext", { richtextFormat: "block" });
const homepage = createField("Homepage", "uri");
const count = createField("Count", "integer");
const ratio = createField("Ratio", "decimal");
const dueDate = createField("Due date", "date");
const completedAt = createField("Completed at", "datetime");
const week = createField("Week", "period", { periodFormat: "week" });
const isPublic = createField("Public", "boolean");
const status = createField("Status", "option", {
  options: [
    { key: "draft", name: "Draft" },
    { key: "active", name: "Active" },
    { key: "complete", name: "Complete" },
  ],
});
const month = createField("Month", "option", {
  options: [
    { key: "january", name: "January" },
    { key: "february", name: "February" },
    { key: "march", name: "March" },
    { key: "april", name: "April" },
    { key: "may", name: "May" },
    { key: "june", name: "June" },
    { key: "july", name: "July" },
    { key: "august", name: "August" },
  ],
});
const owner = createField("Owner", "relation", {
  range: ["Person" as NonNullable<FieldDef["range"]>[number]],
});
const query = createField("Query", "query");
const steps = createField("Steps", "plaintext");
const tag = createField("Tags", "plaintext", {
  plaintextFormat: "identifier",
});
const anna = String(mockRecords[0]!.uid);
const ben = String(mockRecords[1]!.uid);
const many = (field: FieldDef): FieldDef => ({ ...field, allowMultiple: true });

const TextPage = () => (
  <>
    <Case title="Single line" mobile dark>
      <Example field={title} />
      <Example field={title} value="Launch the new site" />
      <Example field={title} attrs={{ required: true }} />
      <Example field={title} value="Launch the new site" readOnly />
    </Case>
    <Case title="Invalid format">
      <Example
        field={createField("Slug", "plaintext", {
          plaintextFormat: "identifier",
        })}
        value="new site"
      />
      <Example field={title} value={"First line\nSecond line"} />
    </Case>
    <Case title="Multiline">
      <Example field={summary} />
      <Example
        field={summary}
        value={"Replaces the old site.\n- Keeps all links\n- Adds search"}
      />
      <Example field={summary} value="# A heading does not fit a block" />
      <Example field={summary} value="Replaces the old site." readOnly />
    </Case>
    <Case title="Links and identifiers">
      <Example field={homepage} value="https://example.com" />
      <Example
        field={createField("File hash", "fileHash")}
        value="9f86d081884c7d65"
      />
      <Example field={createField("Duration", "duration")} value="PT2H" />
      <Example field={createField("Image", "image")} value="/cover.png" />
      <Example field={createField("ID", "seqId")} value={42} />
      <Example field={createField("UID", "uid")} value={anna} />
    </Case>
  </>
);

const NumbersPage = () => (
  <>
    <Case title="Integer">
      <Example field={count} />
      <Example field={count} value={12} />
      <Example field={count} value="12a" />
      <Example field={count} value={12} readOnly />
    </Case>
    <Case title="Decimal">
      <Example field={ratio} value={-0.75} />
      <Example field={ratio} value="three" />
    </Case>
  </>
);

const DatesPage = () => (
  <>
    <Case title="Date" dark>
      <Example field={dueDate} />
      <Example field={dueDate} value="2024-03-25" />
      <Example field={dueDate} value="next week" />
      <Example field={dueDate} value="2024-03-25" readOnly />
    </Case>
    <Case title="Date and time">
      <Example field={completedAt} />
      <Example field={completedAt} value="2024-03-25T10:30:00.000Z" />
    </Case>
    <Case title="Period">
      <Example field={week} />
      <Example field={week} value="2024-W12" />
      <Example field={week} value="2024-12" />
    </Case>
  </>
);

const ChoicesPage = () => (
  <>
    <Case title="Option" dark>
      <Example field={status} />
      <Example field={status} value="active" />
      <Example field={status} value="active" readOnly />
      <Example field={status} value="archived" />
      <Example
        field={status}
        attrs={{ required: true, only: ["draft", "active"] }}
      />
    </Case>
    <Case title="Boolean">
      <Example field={isPublic} />
      <Example field={isPublic} value={true} />
      <Example field={isPublic} value={false} />
    </Case>
  </>
);

const RelationsPage = () => (
  <>
    <Case title="Record search">
      <Example field={owner} search={mockSearch} />
      <Example field={owner} value={anna} search={mockSearch} />
      <Example field={owner} value={anna} search={mockSearch} readOnly />
      <Example field={owner} value="unknown-person" search={mockSearch} />
    </Case>
    <Case title="Without search">
      <Example field={owner} value="anna" />
    </Case>
    <Case title="Results" dark>
      <Opened>
        <Example
          field={createField("Any record", "relation")}
          search={mockSearch}
        />
      </Opened>
      <Opened>
        <Example field={owner} value={anna} search={mockSearch} />
      </Opened>
      <Opened>
        <Example
          field={createField("No matches", "relation")}
          search={async () => ok({ items: [] })}
        />
      </Opened>
      <Opened>
        <Example
          field={createField("Failed search", "relation")}
          search={mockFailedSearch}
        />
      </Opened>
    </Case>
  </>
);

const StructuredPage = () => (
  <Case title="Query">
    <Example field={query} />
    <Example field={query} value={{ filters: { type: "Task" } }} />
    <Example field={query} value='{ "filters": ' />
  </Case>
);

const SeveralValuesPage = () => (
  <>
    <Case title="Text list" mobile>
      <Example field={many(steps)} />
      <Example field={many(steps)} value={["Write the copy", "Publish"]} />
      <Example
        field={many(steps)}
        value={["Write the copy", "Publish"]}
        readOnly
      />
      <Example field={many(steps)} readOnly />
    </Case>
    <Case title="Tags" mobile dark>
      <Example field={many(tag)} />
      <Example field={many(tag)} value={["website", "launch", "design"]} />
      <Example field={many(tag)} value={["website", "new site"]} />
      <Example field={many(tag)} value={["website", "launch"]} readOnly />
    </Case>
    <Case title="Options">
      <Example field={many(status)} value={["active", "archived"]} />
      <Example field={many(status)} value={["active"]} readOnly />
      <Example field={many(month)} value={["march", "may"]} />
    </Case>
    <Case title="Other data types">
      <Example field={many(count)} value={[1, "2x"]} />
      <Example field={many(owner)} value={[anna, ben]} search={mockSearch} />
      <Example field={many(summary)} value={["First block", "Second block"]} />
    </Case>
  </>
);

const OptionButtons = (props: FieldEditorProps) => {
  const { choices, selected, select } = useChoiceEditor(props);
  return (
    <div
      role="group"
      aria-labelledby={props["aria-labelledby"]}
      className="flex gap-2"
    >
      {choices.map(({ key, name }) => (
        <button
          key={key}
          type="button"
          aria-pressed={key === selected}
          disabled={props.readOnly}
          onClick={() => select(key === selected ? null : key)}
          className="rounded-full border border-line px-3 py-1 aria-pressed:bg-accent aria-pressed:text-white"
        >
          {name}
        </button>
      ))}
    </div>
  );
};

const CountedText = (props: FieldEditorProps) => {
  const { text, setText } = useTextEditor(props);
  return (
    <div className="flex items-center gap-3">
      <input
        id={props.id}
        data-slot="text-input"
        value={text}
        readOnly={props.readOnly}
        onChange={(event) => setText(event.target.value)}
      />
      <span className="text-muted">{text.length}/80</span>
    </div>
  );
};

const CustomEditorsPage = () => (
  <Case title="Replaced by data type">
    <Example
      field={status}
      value="active"
      editors={{ option: OptionButtons }}
    />
    <Example
      field={title}
      value="Launch the new site"
      editors={{ plaintext: CountedText }}
    />
  </Case>
);

export const pages: Record<WorkbenchPath, () => ReactElement> = {
  "/ui/fields/text": TextPage,
  "/ui/fields/numbers": NumbersPage,
  "/ui/fields/dates": DatesPage,
  "/ui/fields/choices": ChoicesPage,
  "/ui/fields/relations": RelationsPage,
  "/ui/fields/structured": StructuredPage,
  "/ui/fields/several-values": SeveralValuesPage,
  "/ui/fields/custom-editors": CustomEditorsPage,
  "/ui/records/record": RecordPage,
  "/ui/records/transaction": TransactionPage,
};
