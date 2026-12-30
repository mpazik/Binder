import { describe, expect, it } from "bun:test";
import {
  canHaveAttributes,
  getDeclaredAttributes,
  restoreAttributes,
  stripFieldAttributes,
  withAttributes,
} from "./attributed-value.ts";
import { mockAttributedRecordSchema } from "./attributed-value.mock.ts";
import {
  mockMembersField,
  mockNotesField,
  mockOwnersField,
  mockPriceField,
  mockRoleFieldKey,
  mockTaskType,
} from "./config.mock.ts";
import type { Fieldset, FieldValue } from "./field.ts";
import type { FieldDef } from "./schema.ts";

describe("attributed value", () => {
  const role = { role: "lead" };
  const price = mockAttributedRecordSchema.fields.price!;
  const aliases = mockAttributedRecordSchema.fields.aliases!;

  describe("getDeclaredAttributes", () => {
    const check = (attributes: unknown, expected: string[]) =>
      expect(getDeclaredAttributes({ attributes } as FieldDef)).toEqual(
        expected,
      );

    it("attribute declared by its key is listed", () =>
      check(mockOwnersField.attributes, [mockRoleFieldKey]));

    it("attribute declared as required is listed by its key", () =>
      check([[mockRoleFieldKey, { required: true }]], [mockRoleFieldKey]));

    it("is empty for a field without attributes", () => check(undefined, []));
  });

  describe("canHaveAttributes", () => {
    const check = (fieldDef: FieldDef, expected: boolean) =>
      expect(canHaveAttributes(fieldDef)).toBe(expected);

    it("price that declares attributes can have them", () =>
      check(price, true));

    it("relation that declares none can have them", () =>
      check(mockMembersField, true));

    it("text field that declares none cannot have them", () =>
      check(mockNotesField, false));
  });

  describe("stripFieldAttributes", () => {
    const check = (
      fieldDef: Pick<FieldDef, "dataType" | "allowMultiple">,
      value: FieldValue,
      expected: FieldValue,
    ) => expect(stripFieldAttributes(fieldDef, value)).toEqual(expected);

    it("price with a role becomes the plain price", () =>
      check(price, [5, role], 5));

    it("alias with a role becomes a plain alias in its list", () =>
      check(aliases, ["a", ["b", role]], ["a", "b"]));

    it("strips stored attributes that the field no longer declares", () =>
      check(mockPriceField, [5, role], 5));

    it("field of a type keeps its required rule, which looks like an attribute", () =>
      check(
        { dataType: "optionSet" },
        mockTaskType.fields[0],
        mockTaskType.fields[0],
      ));
  });

  describe("withAttributes", () => {
    const check = (attributes: Fieldset, expected: FieldValue) =>
      expect(withAttributes("a", attributes)).toEqual(expected);

    it("value with a role becomes a pair", () => check(role, ["a", role]));

    it("leaves out empty attributes", () =>
      check({ ...role, rank: null }, ["a", role]));

    it("stores the plain value when every attribute is empty", () =>
      check({ role: null }, "a"));
  });

  describe("restoreAttributes", () => {
    const check = (
      fieldDef: FieldDef,
      value: FieldValue,
      previous: FieldValue | undefined,
      expected: FieldValue,
    ) => expect(restoreAttributes(fieldDef, value, previous)).toEqual(expected);

    it("unchanged single value gets its attributes back", () =>
      check(price, 5, [5, role], [5, role]));

    it("changed price does not get the role of the old price", () =>
      check(price, 6, [5, role], 6));

    it("new value has none", () => check(price, 5, undefined, 5));

    it("unchanged list values get their attributes back", () =>
      check(
        aliases,
        ["a", "new", "c"],
        [["a", role], "b", ["c", role]],
        [["a", role], "new", ["c", role]],
      ));

    it("moved value takes its attributes along", () =>
      check(aliases, ["b", "a"], [["a", role], "b"], ["b", ["a", role]]));

    it("equal values keep their own attributes when a value is added between them", () =>
      check(
        aliases,
        ["a", "new", "a"],
        [
          ["a", { rank: 1 }],
          ["a", { rank: 2 }],
        ],
        [["a", { rank: 1 }], "new", ["a", { rank: 2 }]],
      ));
  });
});
