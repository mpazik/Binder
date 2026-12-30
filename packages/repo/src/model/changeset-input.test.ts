import { describe, it, expect } from "bun:test";
import {
  normalizeInput,
  normalizeListMutationInput,
  type EntityChangesetInput,
} from "./changeset-input.ts";
import { mockAttributedRecordSchema } from "./attributed-value.mock.ts";
import { mockRecordSchema } from "./schema.mock.ts";
import {
  mockChaptersFieldKey,
  mockFavoriteFieldKey,
  mockMembersFieldKey,
  mockOwnersFieldKey,
  mockPriceFieldKey,
  mockRoleFieldKey,
  mockTaskTypeKey,
  mockTeamTypeKey,
} from "./config.mock.ts";
import { mockUserUid } from "./record.mock.ts";
import { tagsFieldKey } from "./schema.ts";

describe("changeset-input", () => {
  describe("normalizeInput", () => {
    describe("allowMultiple plaintext identifier field", () => {
      const check = (tags: string | string[], expected: string[]) => {
        const input: EntityChangesetInput<"record"> = {
          type: mockTaskTypeKey,
          title: "Test Task",
          [tagsFieldKey]: tags,
        };
        expect(normalizeInput(input, mockRecordSchema)).toMatchObject({
          [tagsFieldKey]: expected,
        });
      };

      it("normalizes single value to array", () =>
        check("single-tag", ["single-tag"]));

      it("normalizes comma-separated string to array", () =>
        check("tag1, tag2, tag3", ["tag1", "tag2", "tag3"]));

      it("preserves array values", () => check(["a", "b"], ["a", "b"]));

      it("filters empty items when splitting by delimiter", () =>
        check("a,,b", ["a", "b"]));
    });

    it("does not split non-allowMultiple fields", () => {
      const input: EntityChangesetInput<"record"> = {
        type: mockTaskTypeKey,
        title: "Title, with comma",
      };
      expect(normalizeInput(input, mockRecordSchema)).toMatchObject({
        title: "Title, with comma",
      });
    });

    it("keeps a nested object intact when inserting into an object list", () => {
      const value = { origin: { latitude: 51 } };
      expect(
        normalizeListMutationInput(["insert", value], {
          ...mockRecordSchema.fields.properties,
          allowMultiple: true,
        }),
      ).toEqual(["insert", value]);
    });

    it("normalizes ObjTuple to tuple in allowMultiple relation field", () => {
      const input: EntityChangesetInput<"record"> = {
        type: mockTeamTypeKey,
        [mockMembersFieldKey]: [{ [mockUserUid]: { role: "admin" } }],
      };
      expect(normalizeInput(input, mockRecordSchema)).toMatchObject({
        [mockMembersFieldKey]: [[mockUserUid, { role: "admin" }]],
      });
    });

    it("does not split or wrap a string for a field of several documents", () => {
      const text = "one\n\n---\n\ntwo";
      const schema = {
        ...mockRecordSchema,
        fields: {
          ...mockRecordSchema.fields,
          [mockChaptersFieldKey]: {
            ...mockRecordSchema.fields[mockChaptersFieldKey],
            richtextFormat: "document",
          },
        },
      } as typeof mockRecordSchema;
      const input = {
        type: mockTaskTypeKey,
        title: "Test Task",
        [mockChaptersFieldKey]: text,
      } as EntityChangesetInput<"record">;
      expect(normalizeInput(input, schema)).toEqual(input);
    });

    it("splits string by delimiter for allowMultiple richtext part fields", () => {
      const multiDocContent = `# First Document

Content of first doc.

---

# Second Document

Content of second doc.`;

      const input: EntityChangesetInput<"record"> = {
        type: mockTaskTypeKey,
        title: "Test Task",
        [mockChaptersFieldKey]: multiDocContent as unknown as string[],
      };
      expect(normalizeInput(input, mockRecordSchema)).toMatchObject({
        [mockChaptersFieldKey]: [
          "# First Document\n\nContent of first doc.",
          "# Second Document\n\nContent of second doc.",
        ],
      });
    });

    it("keeps single part without delimiter as single-element array", () => {
      const singleDocContent = `# Single Document

Content without any delimiter.`;

      const input: EntityChangesetInput<"record"> = {
        type: mockTaskTypeKey,
        title: "Test Task",
        [mockChaptersFieldKey]: singleDocContent as unknown as string[],
      };
      expect(normalizeInput(input, mockRecordSchema)).toMatchObject({
        [mockChaptersFieldKey]: [singleDocContent],
      });
    });
  });

  describe("normalizeInput value types", () => {
    const check = (fields: Record<string, unknown>, expected: object) =>
      expect(
        normalizeInput(
          {
            type: mockTeamTypeKey,
            ...fields,
          } as EntityChangesetInput<"record">,
          mockRecordSchema,
        ),
      ).toMatchObject(expected);

    it("reads text as a number for a decimal field", () =>
      check({ [mockPriceFieldKey]: "1.10" }, { [mockPriceFieldKey]: 1.1 }));

    it("reads text as a boolean for a boolean field", () =>
      check(
        { [mockFavoriteFieldKey]: "true" },
        { [mockFavoriteFieldKey]: true },
      ));

    it("reads the attributes of a relation tuple by their fields", () =>
      check(
        { [mockMembersFieldKey]: [[mockUserUid, { [mockRoleFieldKey]: 7 }]] },
        { [mockMembersFieldKey]: [[mockUserUid, { [mockRoleFieldKey]: "7" }]] },
      ));

    it("reads the attributes of a relation object tuple by their fields", () =>
      check(
        {
          [mockMembersFieldKey]: [{ [mockUserUid]: { [mockRoleFieldKey]: 7 } }],
        },
        { [mockMembersFieldKey]: [[mockUserUid, { [mockRoleFieldKey]: "7" }]] },
      ));

    it("reads the attributes of a patch mutation by their fields", () =>
      check(
        {
          [mockOwnersFieldKey]: [
            ["patch", mockUserUid, { [mockRoleFieldKey]: 7 }],
          ],
        },
        {
          [mockOwnersFieldKey]: [
            ["patch", mockUserUid, { [mockRoleFieldKey]: "7" }],
          ],
        },
      ));

    it("reads the default of a field definition as the type of the field", () =>
      check(
        { type: "Field", dataType: "decimal", default: "1.10" },
        { default: 1.1 },
      ));

    it("keeps a value that cannot be read as the field type", () =>
      check(
        { [mockPriceFieldKey]: "cheap" },
        { [mockPriceFieldKey]: "cheap" },
      ));
  });

  describe("normalizeInput field attributes", () => {
    const role = { role: "lead" };
    const check = (
      fields: Record<string, unknown>,
      expected: Record<string, unknown> = fields,
    ) =>
      expect(
        normalizeInput(
          {
            type: mockTaskTypeKey,
            ...fields,
          } as EntityChangesetInput<"record">,
          mockAttributedRecordSchema,
        ) as unknown,
      ).toEqual({ type: mockTaskTypeKey, ...expected });

    it("reads the map form of a single value as a pair", () =>
      check({ email: { rating: role } }, { email: ["rating", role] }));

    it("reads the map form in a list as a pair", () =>
      check(
        { aliases: ["title", { rating: role }] },
        { aliases: ["title", ["rating", role]] },
      ));

    it("score written as the key of a map becomes a number", () =>
      check({ scores: [{ 5: role }] }, { scores: [[5, role]] }));

    it("object that holds one nested object stays an object", () =>
      check({ origin: { rating: role } }));

    it("object in a list that holds one nested object stays an object", () =>
      check({ stops: [{ rating: role }] }));

    it("rank written as text becomes a number, and role written as a number becomes text", () =>
      check(
        { aliases: [["rating", { rank: "3", role: 7 }]] },
        { aliases: [["rating", { rank: 3, role: "7" }]] },
      ));

    it("stores a list value with no attributes as the plain value", () =>
      check({ aliases: [["rating", {}]] }, { aliases: ["rating"] }));

    it("stores a single value with an empty attribute as the plain value", () =>
      check({ email: ["rating", { role: null }] }, { email: "rating" }));
  });

  describe("normalizeListMutationInput", () => {
    const check = (
      input: Parameters<typeof normalizeListMutationInput>[0],
      expected: ReturnType<typeof normalizeListMutationInput>,
    ) => {
      expect(normalizeListMutationInput(input)).toEqual(expected);
    };

    it("produces 2-element remove when position is absent", () =>
      check(["remove", "urgent"], ["remove", "urgent"]));

    it("produces 3-element remove when position is provided", () =>
      check(["remove", "urgent", 0], ["remove", "urgent", 0]));

    it("produces 2-element insert when position is absent", () =>
      check(["insert", "tag"], ["insert", "tag"]));

    it("produces 3-element insert when position is provided", () =>
      check(["insert", "tag", 1], ["insert", "tag", 1]));

    it("survives JSON round-trip without gaining null position", () => {
      const roundTripped = JSON.parse(
        JSON.stringify(normalizeListMutationInput(["remove", "urgent"])),
      );
      expect(roundTripped).toEqual(["remove", "urgent"]);
    });
  });
});
