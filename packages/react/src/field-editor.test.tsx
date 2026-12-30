import { describe, expect, it } from "bun:test";
import { useState } from "react";
import type { UserEvent } from "@testing-library/user-event";
import {
  type FieldAttrDef,
  type FieldDef,
  type FieldValue,
  standardFields,
} from "@binder/repo/model";
import {
  createField,
  mockFailedSearch,
  mockSearch,
} from "../workbench/fixtures.ts";
import {
  render,
  screen,
  setupDom,
  userEvent,
  waitFor,
  within,
} from "./dom.mock.ts";
import {
  Field,
  type FieldEditorProps,
  type FieldEditors,
  type RecordSearch,
  useChoiceEditor,
  validateField,
} from "./index.ts";

const title = createField("Title", "plaintext");
const count = createField("Count", "integer");
const ratio = createField("Ratio", "decimal");
const status = createField("Status", "option", {
  options: [{ key: "draft", name: "Draft" }, { key: "active" }],
});
const owner = createField("Owner", "relation", {
  range: ["Person"] as FieldDef["range"],
});
const tags = createField("Tags", "plaintext", { allowMultiple: true });

type Scenario = {
  field: FieldDef;
  attrs?: FieldAttrDef;
  value?: FieldValue;
  readOnly?: boolean;
  search?: RecordSearch;
  editors?: FieldEditors;
};

const renderField = (scenario: Scenario) => {
  const changes: FieldValue[] = [];
  const Host = () => {
    const [value, setValue] = useState(scenario.value);
    return (
      <Field
        {...scenario}
        value={value}
        onChange={(next) => {
          changes.push(next);
          setValue(next);
        }}
        errors={validateField(scenario.field, value, scenario.attrs)}
      />
    );
  };
  render(<Host />);
  return { user: userEvent.setup(), changes };
};

const checkEdit = async (
  scenario: Scenario,
  act: (user: UserEvent) => Promise<void>,
  expected: FieldValue,
) => {
  const { user, changes } = renderField(scenario);
  await act(user);
  expect(changes.at(-1)).toEqual(expected);
};

const getValue = (label: string) =>
  screen.getByLabelText<HTMLInputElement>(label).value;

const waitForValue = (label: string, value: string) =>
  waitFor(() => expect(getValue(label)).toBe(value));

const getErrors = () =>
  screen.queryAllByRole("listitem").map((item) => item.textContent);

describe("field editors", () => {
  setupDom();

  describe("text", () => {
    it("text typed into an empty field is stored as written", () =>
      checkEdit(
        { field: title },
        (user) => user.type(screen.getByLabelText("Title"), "Launch"),
        "Launch",
      ));

    it("cleared text becomes no value", () =>
      checkEdit(
        { field: title, value: "Launch" },
        (user) => user.clear(screen.getByLabelText("Title")),
        null,
      ));

    it("line breaks of a single-line field stay visible", () => {
      renderField({ field: title, value: "First\nSecond" });
      expect(getValue("Title")).toBe("First\nSecond");
    });

    it("edits properties as JSON and validates the object", async () => {
      const { user, changes } = renderField({
        field: standardFields.properties,
      });
      const editor = screen.getByLabelText("Properties");
      await user.click(editor);
      await user.paste("[1, 2]");
      expect(getErrors()).toEqual([expect.stringContaining("Expected object")]);
      await user.clear(editor);
      await user.paste('{"labels":["one", "two"], "visible":false}');
      expect(getErrors()).toEqual([]);
      expect(changes.at(-1)).toEqual({
        labels: ["one", "two"],
        visible: false,
      });
    });

    it("query written as JSON is stored as a structured value", () =>
      checkEdit(
        { field: createField("Query", "query"), value: { limit: 1 } },
        async (user) => {
          await user.clear(screen.getByLabelText("Query"));
          await user.paste('{ "filters": { "type": "Task" } }');
        },
        { filters: { type: "Task" } },
      ));
  });

  describe("values with attributes", () => {
    const note = { note: "x" };

    it("text with a note shows the note outside the input", () => {
      renderField({ field: title, value: ["Launch", note] });
      expect({
        input: getValue("Title"),
        attributes: screen.queryByText("(note: x)") !== null,
      }).toEqual({ input: "Launch", attributes: true });
    });

    it("linked person is shown by name, with the attributes", async () => {
      renderField({
        field: owner,
        value: ["anna", note],
        search: mockSearch,
      });
      await waitForValue("Owner", "Anna Nowak");
      expect(screen.getByText("(note: x)")).toBeDefined();
    });

    it("changed number loses its attributes", () =>
      checkEdit(
        { field: count, value: [5, note] },
        (user) => user.type(screen.getByLabelText("Count"), "0"),
        50,
      ));

    it("text that is changed back keeps its attributes", () =>
      checkEdit(
        { field: title, value: ["Launch", note] },
        (user) => user.type(screen.getByLabelText("Title"), "e{Backspace}"),
        ["Launch", note],
      ));

    it("edit of one row keeps the attributes of the others", () =>
      checkEdit(
        { field: tags, value: [["one", note], "two"] },
        (user) => user.type(screen.getByLabelText("Tags 2"), "!"),
        [["one", note], "two!"],
      ));

    it("moved row takes its attributes along, also between equal values", () =>
      checkEdit(
        {
          field: tags,
          value: [
            ["one", note],
            ["one", { note: "y" }],
          ],
        },
        (user) =>
          user.click(screen.getByRole("button", { name: "Move down: Tags 1" })),
        [
          ["one", { note: "y" }],
          ["one", note],
        ],
      ));

    it("typing a new tag keeps the note of the stored tag", () =>
      checkEdit(
        {
          field: { ...tags, plaintextFormat: "identifier" },
          value: [["web", note]],
        },
        (user) => user.type(screen.getByLabelText("Tags"), "new"),
        [["web", note], "new"],
      ));

    it("checked option keeps the attributes of the others", () =>
      checkEdit(
        {
          field: { ...status, allowMultiple: true },
          value: [["draft", note]],
        },
        (user) => user.click(screen.getByRole("checkbox", { name: "active" })),
        [["draft", note], "active"],
      ));
  });

  describe("numbers", () => {
    it("digits typed into an integer field are stored as a number", () =>
      checkEdit(
        { field: count },
        (user) => user.type(screen.getByLabelText("Count"), "12"),
        12,
      ));

    it("unfinished decimal that ends in a point keeps the point visible", async () => {
      const { user, changes } = renderField({ field: ratio });
      await user.type(screen.getByLabelText("Ratio"), "1.");
      expect({ text: getValue("Ratio"), changes }).toEqual({
        text: "1.",
        changes: [1],
      });
    });

    it("text that is not a number stays visible with an error", async () => {
      const { user, changes } = renderField({ field: count });
      await user.type(screen.getByLabelText("Count"), "12a");
      expect({
        text: getValue("Count"),
        value: changes.at(-1),
        errors: getErrors(),
      }).toEqual({
        text: "12a",
        value: "12a",
        errors: ['"12a" is not a whole number'],
      });
    });

    it("integer too large to store exactly is refused and stays visible", async () => {
      const { user } = renderField({ field: count });
      await user.type(screen.getByLabelText("Count"), "9007199254740993");
      expect({ text: getValue("Count"), errors: getErrors() }).toEqual({
        text: "9007199254740993",
        errors: ['"9007199254740993" is too large to store exactly'],
      });
    });
  });

  describe("dates", () => {
    it("date that a date control cannot show appears as text", () => {
      renderField({ field: createField("Due", "date"), value: "2024-02-30" });
      const input = screen.getByLabelText<HTMLInputElement>("Due");
      expect({ type: input.type, value: input.value }).toEqual({
        type: "text",
        value: "2024-02-30",
      });
    });

    it("timestamp edited in a time zone ahead of UTC is stored in UTC", async () => {
      const { TZ } = process.env;
      process.env.TZ = "Europe/Warsaw";
      const { user, changes } = renderField({
        field: createField("Done", "datetime"),
        value: "2024-01-15T10:30:00.000Z",
      });
      const shown = getValue("Done");
      await user.clear(screen.getByLabelText("Done"));
      await user.type(screen.getByLabelText("Done"), "2024-07-15T11:30");
      process.env.TZ = TZ ?? "UTC";
      expect({ shown, stored: changes.at(-1) }).toEqual({
        shown: "2024-01-15T11:30",
        stored: "2024-07-15T09:30:00.000Z",
      });
    });

    it("timestamp with an impossible date appears as text", () => {
      const value = "2024-02-30T10:00:00.000Z";
      renderField({ field: createField("Done", "datetime"), value });
      expect(getValue("Done")).toBe(value);
    });
  });

  describe("choices", () => {
    it("option picked by its name is stored by its key", () =>
      checkEdit(
        { field: status, value: "active" },
        (user) => user.selectOptions(screen.getByLabelText("Status"), "Draft"),
        "draft",
      ));

    it("'No' is stored as false, not as no value", () =>
      checkEdit(
        { field: createField("Public", "boolean") },
        (user) => user.selectOptions(screen.getByLabelText("Public"), "No"),
        false,
      ));

    it("only the options that the type allows are offered", () => {
      renderField({ field: status, attrs: { only: ["active"] } });
      const options = screen.getAllByRole("option");
      expect(options.map((it) => it.textContent)).toEqual([
        "Not set",
        "active",
      ]);
    });

    it("stored value outside the options of the field stays selected", () => {
      renderField({ field: status, value: "archived" });
      expect(getValue("Status")).toBe("archived");
    });
  });

  describe("relations", () => {
    it("record found by title is linked by its uid", () =>
      checkEdit(
        { field: owner, search: mockSearch },
        async (user) => {
          await user.type(screen.getByLabelText("Owner"), "ben");
          await screen.findByRole("option", { name: /Ben Clarke/ });
          await user.keyboard("{Enter}");
        },
        "0bbbbbbbbbb",
      ));

    it("relation limited to people does not offer projects", async () => {
      const { user } = renderField({ field: owner, search: mockSearch });
      await user.click(screen.getByLabelText("Owner"));
      const options = await screen.findAllByRole("option");
      expect(options.map((it) => it.textContent)).toEqual([
        "Anna NowakPerson",
        "Ben ClarkePerson",
      ]);
    });

    it("record type that allows only projects does not offer people", async () => {
      const { user } = renderField({
        field: createField("Link", "relation"),
        attrs: { only: ["Project"] },
        search: mockSearch,
      });
      await user.click(screen.getByLabelText("Link"));
      const options = await screen.findAllByRole("option");
      expect(options.map((it) => it.textContent)).toEqual([
        "Launch siteProject",
      ]);
    });

    it("record linked by its key is shown by its title", async () => {
      renderField({ field: owner, value: "anna", search: mockSearch });
      await waitForValue("Owner", "Anna Nowak");
    });

    it("abandoned search keeps the linked record", async () => {
      const { user, changes } = renderField({
        field: owner,
        value: "anna",
        search: mockSearch,
      });
      await waitForValue("Owner", "Anna Nowak");
      await user.type(screen.getByLabelText("Owner"), "ben");
      await user.keyboard("{Escape}");
      expect({ text: getValue("Owner"), changes }).toEqual({
        text: "Anna Nowak",
        changes: [],
      });
    });

    it("picking the linked record again keeps its attributes", async () => {
      const { user, changes } = renderField({
        field: owner,
        value: ["anna", { role: "lead" }],
        search: mockSearch,
      });
      await waitForValue("Owner", "Anna Nowak");
      await user.click(screen.getByLabelText("Owner"));
      await user.click(await screen.findByRole("option", { name: /Anna/ }));
      expect(changes).toEqual([]);
    });

    it("Enter without a search keeps the linked record", async () => {
      const { user, changes } = renderField({
        field: owner,
        value: "ben",
        search: mockSearch,
      });
      await user.click(screen.getByLabelText("Owner"));
      await screen.findAllByRole("option");
      await user.keyboard("{Enter}");
      expect(changes).toEqual([]);
    });

    it("failed search tells the reason", async () => {
      const { user } = renderField({ field: owner, search: mockFailedSearch });
      await user.click(screen.getByLabelText("Owner"));
      expect(
        await screen.findByText("Search failed: The server does not respond"),
      ).toBeDefined();
    });

    it("reference is typed when the host has no search", () =>
      checkEdit(
        { field: owner },
        (user) => user.type(screen.getByLabelText("Owner"), "anna"),
        "anna",
      ));
  });

  describe("several linked records", () => {
    const owners = { ...owner, allowMultiple: true };
    const pickBen = async (user: UserEvent) => {
      await user.type(screen.getByRole("combobox"), "ben");
      await user.click(await screen.findByRole("option", { name: /Ben/ }));
    };

    it("record found by title is added after a linked lead, who keeps the role", () =>
      checkEdit(
        {
          field: owners,
          value: [["0aaaaaaaaaa", { role: "lead" }]],
          search: mockSearch,
        },
        pickBen,
        [["0aaaaaaaaaa", { role: "lead" }], "0bbbbbbbbbb"],
      ));

    it("record that is already linked is not added again", async () => {
      const { user, changes } = renderField({
        field: owners,
        value: ["0bbbbbbbbbb"],
        search: mockSearch,
      });
      await pickBen(user);
      expect(changes).toEqual([]);
    });

    it("removing the only record leaves no value", () =>
      checkEdit(
        { field: owners, value: ["0bbbbbbbbbb"], search: mockSearch },
        (user) =>
          user.click(screen.getByRole("button", { name: "Remove: Owner 1" })),
        null,
      ));
  });

  describe("description", () => {
    const described = { ...title, description: "Shown in lists" };
    const getTooltip = () =>
      document.querySelector('[data-slot="binder-field-description"]')
        ?.textContent;

    it("description opens when Tab reaches the field and closes on typing", async () => {
      const { user } = renderField({ field: described });
      await user.tab();
      const afterTab = getTooltip();
      await user.keyboard("a");
      await waitFor(() => expect(getTooltip()).toBeUndefined());
      expect(afterTab).toBe("Shown in lists");
    });

    it("closed description still describes the control to screen readers", () => {
      renderField({ field: described });
      const id = screen.getByRole("textbox").getAttribute("aria-describedby");
      expect({
        isOpen: getTooltip() !== undefined,
        description: document.getElementById(id!)?.textContent,
      }).toEqual({ isOpen: false, description: "Shown in lists" });
    });
  });

  describe("several values", () => {
    it("added row receives the typing and joins the value once filled", async () => {
      const { user, changes } = renderField({ field: tags, value: ["web"] });
      await user.click(screen.getByRole("button", { name: "Add: Tags" }));
      const beforeTyping = [...changes];
      await user.keyboard("ui");
      expect({ beforeTyping, value: changes.at(-1) }).toEqual({
        beforeTyping: [],
        value: ["web", "ui"],
      });
    });

    it("moved value changes the order", () =>
      checkEdit(
        { field: tags, value: ["a", "b", "c"] },
        (user) =>
          user.click(screen.getByRole("button", { name: "Move up: Tags 3" })),
        ["a", "c", "b"],
      ));

    it("move past the end does not take the focus later", () =>
      checkEdit(
        { field: tags, value: ["a", "b"] },
        async (user) => {
          await user.click(
            screen.getByRole("button", { name: "Move up: Tags 1" }),
          );
          await user.type(screen.getByLabelText("Tags 2"), "xyz");
        },
        ["a", "bxyz"],
      ));

    it("added row does not change an empty list", async () => {
      const { user, changes } = renderField({ field: tags, value: [] });
      await user.click(screen.getByRole("button", { name: "Add: Tags" }));
      expect(changes).toEqual([]);
    });

    it("same invalid number in two rows is reported once", () => {
      renderField({
        field: { ...count, allowMultiple: true },
        value: ["2x", "2x"],
      });
      expect(getErrors()).toEqual(['"2x" is not a whole number']);
    });

    it("removing the only value of a list leaves no value", () =>
      checkEdit(
        { field: tags, value: ["web"] },
        (user) =>
          user.click(screen.getByRole("button", { name: "Remove: Tags 1" })),
        null,
      ));

    it("each value uses the editor of the data type", () =>
      checkEdit(
        { field: { ...count, allowMultiple: true }, value: [1, 2] },
        (user) => user.type(screen.getByLabelText("Count 2"), "0"),
        [1, 20],
      ));
  });

  describe("tags", () => {
    const labels = { ...tags, plaintextFormat: "identifier" } as FieldDef;
    const input = () => screen.getByLabelText<HTMLInputElement>("Tags");

    it("typed tag joins the others on Enter and empties the input", async () => {
      const { user, changes } = renderField({ field: labels, value: ["web"] });
      await user.type(input(), "ui{Enter}");
      expect({
        value: changes.at(-1),
        text: input().value,
        chip: screen.queryByText("ui") !== null,
      }).toEqual({ value: ["web", "ui"], text: "", chip: true });
    });

    it("tag typed without Enter is part of the value", () =>
      checkEdit(
        { field: labels, value: ["web"] },
        (user) => user.type(input(), "ui"),
        ["web", "ui"],
      ));

    it("pasted comma-separated list with a tag already present adds only the new tags", () =>
      checkEdit(
        { field: labels, value: ["web"] },
        async (user) => {
          await user.click(input());
          await user.paste("ui, web, , launch");
          await user.keyboard("{Enter}");
        },
        ["web", "ui", "launch"],
      ));

    it("removing the last tag leaves no value and returns to the input", async () => {
      const { user, changes } = renderField({ field: labels, value: ["web"] });
      await user.click(screen.getByRole("button", { name: "Remove: web" }));
      expect({
        changes,
        isFocused: document.activeElement === input(),
      }).toEqual({ changes: [null], isFocused: true });
    });

    it("text that is not an identifier stays visible with an error", async () => {
      const { user, changes } = renderField({ field: labels });
      await user.type(input(), "new site{Enter}");
      expect({ value: changes.at(-1), errorCount: getErrors().length }).toEqual(
        {
          value: ["new site"],
          errorCount: 1,
        },
      );
    });

    it("editor from the host edits each value instead", () => {
      renderField({
        field: labels,
        value: ["web", "ui"],
        editors: { plaintext: ({ value }) => <b>{String(value)}!</b> },
      });
      expect(screen.getByText("ui!")).toBeDefined();
    });
  });

  it("read-only field shows its value as text without any control", () => {
    renderField({ field: status, value: "draft", readOnly: true });
    expect({
      text: screen.getByRole("group", { name: "Status" }).textContent,
      controls: document.querySelectorAll("input, select, button").length,
    }).toEqual({ text: "Draft", controls: 0 });
  });

  describe("several options", () => {
    const labels = { ...status, allowMultiple: true };
    const longList = Array.from({ length: 8 }, (_, i) => ({ key: `o${i}` }));

    it("option checked in a short list joins the value", () =>
      checkEdit(
        { field: labels, value: ["active"] },
        (user) => user.click(screen.getByRole("checkbox", { name: "Draft" })),
        ["active", "draft"],
      ));

    it("unchecking the only option leaves no value", () =>
      checkEdit(
        { field: labels, value: ["active"] },
        (user) => user.click(screen.getByRole("checkbox", { name: "active" })),
        null,
      ));

    it("stored value outside the options of the field can be unchecked", () =>
      checkEdit(
        { field: labels, value: ["archived", "draft"] },
        (user) =>
          user.click(screen.getByRole("checkbox", { name: /archived/ })),
        ["draft"],
      ));

    it("list of eight options is picked in rows instead of checkboxes", () => {
      renderField({ field: { ...labels, options: longList }, value: ["o1"] });
      expect({
        checkboxes: screen.queryAllByRole("checkbox").length,
        dropdowns: screen.getAllByRole("combobox").length,
      }).toEqual({ checkboxes: 0, dropdowns: 1 });
    });
  });

  it("ids are read-only, also as a list", () => {
    renderField({
      field: createField("Ids", "uid", { allowMultiple: true }),
      value: ["0aaaaaaaaaa"],
    });
    expect(document.querySelectorAll("input, button").length).toBe(0);
  });

  it("missing required value is described on its control", () => {
    renderField({ field: title, attrs: { required: true } });
    const errorsId = screen
      .getByRole("textbox")
      .getAttribute("aria-describedby");
    const errors = document.getElementById(errorsId!)!;
    expect(within(errors).getByText("A value is required")).toBeDefined();
  });

  it("option picked in a custom editor from the host is stored", () => {
    const StatusButtons = (props: FieldEditorProps) => {
      const { choices, select } = useChoiceEditor(props);
      return choices.map(({ key, name }) => (
        <button key={key} onClick={() => select(key)}>
          {name}
        </button>
      ));
    };
    return checkEdit(
      { field: status, editors: { option: StatusButtons } },
      (user) => user.click(screen.getByRole("button", { name: "Draft" })),
      "draft",
    );
  });
});
