import { describe, expect, it } from "bun:test";
import type { FieldValue } from "@binder/repo/model";
import { mockAttributedRecordSchema } from "@binder/repo/mocks";
import { validateField } from "./index.ts";

describe("field validation", () => {
  describe("price with a role", () => {
    const check = (value: FieldValue, expected: string[]) =>
      expect(
        validateField(
          mockAttributedRecordSchema.fields.price!,
          value,
          undefined,
          mockAttributedRecordSchema,
        ),
      ).toEqual(expected);

    it("number with a declared role is accepted", () =>
      check([5, { role: "estimate" }], []));

    it("object as the role is refused", () =>
      check(
        [5, { role: { nested: 1 } }],
        ["role: Expected string for plaintext, got: object"],
      ));

    it("attribute that the field does not declare is refused", () =>
      check([5, { other: 1 }], [expect.stringContaining("does not accept")]));

    it("text that is not a number is refused", () =>
      check(["5x", { role: "estimate" }], ['"5x" is not a number']));
  });
});
