import { describe, expect, it } from "bun:test";
import type { EntityKey, Fieldset } from "@binder/repo/model";
import {
  createField,
  createSearch,
  mockFailedSearch,
  mockRecords,
  mockSearch,
} from "../workbench/fixtures.ts";
import { render, screen, setupDom, userEvent } from "./dom.mock.ts";
import {
  type RecordItemProps,
  type RecordSearch,
  RelationDisplay,
} from "./index.ts";

const people = createField("People", "relation", { allowMultiple: true });
const tasks = createField("Tasks", "relation", {
  allowMultiple: true,
  inverseOf: "project" as EntityKey,
});
const projectUid = "0cccccccccc";

const createTasks = (count: number): Fieldset[] =>
  Array.from({ length: count }, (_, index) => ({
    uid: `task-${index + 1}`,
    type: "Task",
    title: `Task ${index + 1}`,
    project: projectUid,
  }));

const renderTasks = (search: RecordSearch) =>
  render(
    <RelationDisplay field={tasks} relatedTo={projectUid} search={search} />,
  );

const getItemTexts = () =>
  screen.getAllByRole("listitem").map((item) => item.textContent);

const PersonItem = ({
  record,
  label,
  href,
  linkAttributes,
}: RecordItemProps) => (
  <a
    href={href}
  >{`${label}, ${String(record.key)}, ${String(linkAttributes.role)}`}</a>
);

describe("relation display", () => {
  setupDom();

  describe("records in the value", () => {
    it("people linked by UID and by key keep their order, and a missing one shows its key", async () => {
      render(
        <RelationDisplay
          field={people}
          value={["ben", "nobody", "0aaaaaaaaaa"]}
          search={mockSearch}
        />,
      );
      await screen.findByText("Anna Nowak");
      expect(getItemTexts()).toEqual(["Ben Clarke", "nobody", "Anna Nowak"]);
    });

    it("two people and a project are found with one search", async () => {
      let count = 0;
      render(
        <RelationDisplay
          field={people}
          value={["0aaaaaaaaaa", "0bbbbbbbbbb", "0cccccccccc"]}
          search={(query) => {
            count += 1;
            return mockSearch(query);
          }}
        />,
      );
      await screen.findByText("Launch site");
      expect(count).toBe(1);
    });

    it("person linked with a role uses the component for people, and a project without a component shows its title", async () => {
      render(
        <RelationDisplay
          field={people}
          value={[["0aaaaaaaaaa", { role: "lead" }], "0cccccccccc"]}
          search={mockSearch}
          getRecordHref={(ref) => `/records/${ref}`}
          recordItems={{ Person: PersonItem }}
        />,
      );
      const person = await screen.findByText("Anna Nowak, anna, lead");
      expect({
        href: person.getAttribute("href"),
        items: getItemTexts(),
      }).toEqual({
        href: "/records/0aaaaaaaaaa",
        items: ["Anna Nowak, anna, lead", "Launch site"],
      });
    });

    it("component of this list has priority over the one for the record type", async () => {
      render(
        <RelationDisplay
          field={people}
          value={["anna"]}
          search={mockSearch}
          recordItems={{ Person: PersonItem }}
          item={({ label }) => <b>{label}</b>}
        />,
      );
      expect((await screen.findByText("Anna Nowak")).tagName).toBe("B");
    });
  });

  describe("records that link to this one", () => {
    it("project lists its own tasks only", async () => {
      const other = { ...createTasks(1)[0], title: "Other", project: "0other" };
      renderTasks(createSearch([...mockRecords, ...createTasks(2), other]));
      await screen.findByText("Task 1");
      expect(getItemTexts()).toEqual(["Task 1", "Task 2"]);
    });

    it("project with 25 tasks shows 20, then all, and moves the focus to the 21st", async () => {
      renderTasks(createSearch(createTasks(25)));
      const more = await screen.findByRole("button", {
        name: "Show more: Tasks",
      });
      const before = screen.queryByText("Task 21");
      await userEvent.setup().click(more);
      await screen.findByText("Task 25");
      expect({
        before,
        focused: document.activeElement?.textContent,
        button: screen.queryByRole("button"),
      }).toEqual({ before: null, focused: "Task 21", button: null });
    });

    it("project without tasks shows none", async () => {
      renderTasks(createSearch([]));
      expect(await screen.findByText("None")).toBeDefined();
    });

    it("failed search tells the reason instead of an empty list", async () => {
      renderTasks(mockFailedSearch);
      expect(
        await screen.findByText("Could not load: The server does not respond"),
      ).toBeDefined();
    });
  });
});
