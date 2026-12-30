import { describe, expect, it } from "bun:test";
import type { FieldDef, FieldValue } from "@binder/repo/model";
import { createField, mockSearch } from "../workbench/fixtures.ts";
import { mockSchema, mockTask } from "../workbench/record-fixtures.ts";
import { render, screen, setupDom } from "./dom.mock.ts";
import { FieldDisplay, FieldsetDisplay } from "./index.ts";

const status = createField("Status", "option", {
  options: [{ key: "draft", name: "Draft" }, { key: "active" }],
});
const owner = createField("Owner", "relation");

const getText = (field: FieldDef, value: FieldValue | undefined) =>
  render(<FieldDisplay field={field} value={value} />).container.textContent;

const checkText = (
  field: FieldDef,
  value: FieldValue | undefined,
  expected: string,
) => expect(getText(field, value)).toBe(expected);

const inTimeZone = <T,>(timeZone: string, act: () => T): T => {
  const { TZ } = process.env;
  process.env.TZ = timeZone;
  const result = act();
  process.env.TZ = TZ ?? "UTC";
  return result;
};

const getRows = () =>
  screen
    .getAllByRole("term")
    .map((term) => [term.textContent, term.nextElementSibling?.textContent]);

describe("displays", () => {
  setupDom();

  describe("field", () => {
    it("option with a name and a key is shown by its name", () =>
      checkText(status, "draft", "Draft"));

    it("stored option missing from the options of the field is shown by its key", () =>
      checkText(status, "archived", "archived"));

    it("number with two attributes is followed by both", () =>
      checkText(
        createField("Count", "integer"),
        [5, { note: "estimate", rank: 2 }],
        "5 (note: estimate, rank: 2)",
      ));

    it("note on the second of two steps is shown after that step", () =>
      checkText(
        createField("Steps", "plaintext", { allowMultiple: true }),
        ["one", ["two", { note: "x" }]],
        "onetwo (note: x)",
      ));

    it("option with an attribute is shown by its name", () =>
      checkText(status, ["draft", { note: "x" }], "Draft (note: x)"));

    it("false is shown as an answer, not as a missing value", () =>
      checkText(createField("Public", "boolean"), false, "No"));

    it("missing value is not set", () => checkText(status, null, "Not set"));

    it("empty list is not set", () =>
      checkText({ ...status, allowMultiple: true }, [], "Not set"));

    it("date keeps its day in a time zone behind UTC", () =>
      expect(
        inTimeZone("America/New_York", () =>
          getText(createField("Due", "date"), "2024-03-25"),
        ),
      ).toContain("25"));

    it("evening timestamp in UTC is shown on the next day in Tokyo", () =>
      expect(
        inTimeZone("Asia/Tokyo", () =>
          getText(createField("Done", "datetime"), "2024-03-25T20:30:00.000Z"),
        ),
      ).toContain("26"));

    it("date that does not exist is shown as written", () =>
      checkText(createField("Due", "date"), "2024-02-30", "2024-02-30"));

    it("https address is a link to that address", () => {
      const url = "https://example.com/";
      render(<FieldDisplay field={createField("Page", "uri")} value={url} />);
      expect(screen.getByRole("link").getAttribute("href")).toBe(url);
    });

    it("address that would run a script is not a link", () => {
      const value = "javascript:alert(1)";
      render(<FieldDisplay field={createField("Page", "uri")} value={value} />);
      expect(screen.queryByRole("link")).toBeNull();
    });

    it("record linked with a role is a link by its title, followed by the role", async () => {
      render(
        <FieldDisplay
          field={owner}
          value={["anna", { role: "lead" }]}
          search={mockSearch}
          getRecordHref={(ref) => `/records/${ref}`}
        />,
      );
      const link = await screen.findByRole("link", { name: "Anna Nowak" });
      expect({
        href: link.getAttribute("href"),
        text: link.parentElement?.textContent,
      }).toEqual({ href: "/records/anna", text: "Anna Nowak (role: lead)" });
    });

    it("linked record is shown by its key when the host has no search", () =>
      checkText(owner, "anna", "anna"));
  });

  describe("fieldset", () => {
    it("task without a due date and an owner leaves out both fields", () => {
      render(
        <FieldsetDisplay
          schema={mockSchema}
          values={{ ...mockTask, due: null, owner: null }}
        />,
      );
      expect(getRows()).toEqual([
        ["Title", "Write the copy"],
        ["Key", "write-copy"],
        ["Status", "Active"],
        ["Labels", "Content"],
      ]);
    });

    it("value outside the type is listed after its fields", () => {
      render(
        <FieldsetDisplay
          schema={mockSchema}
          values={{ type: "Person", due: "someday", title: "Kim" }}
        />,
      );
      expect(getRows()).toEqual([
        ["Title", "Kim"],
        ["Due", "someday"],
      ]);
    });

    it("task with only its status and title picked lists the status first", () => {
      render(
        <FieldsetDisplay
          schema={mockSchema}
          values={mockTask}
          fields={["status", "title"]}
        />,
      );
      expect(getRows()).toEqual([
        ["Status", "Active"],
        ["Title", "Write the copy"],
      ]);
    });
  });
});
