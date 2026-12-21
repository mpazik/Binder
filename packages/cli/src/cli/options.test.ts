import { describe, expect, it } from "bun:test";
import { findInvalidNumberArg } from "./options.ts";

describe("findInvalidNumberArg", () => {
  it("number argument with a non-numeric value is rejected by name", () => {
    expect(findInvalidNumberArg({ _: ["search"], limit: NaN })).toBe("limit");
  });

  it("non-numeric value given through a short alias is rejected under the full argument name", () => {
    expect(findInvalidNumberArg({ n: NaN, count: NaN })).toBe("count");
  });

  it("valid numbers and other values are accepted", () => {
    expect(
      findInvalidNumberArg({ _: ["tx", "log"], limit: 0, skip: -1, q: "x" }),
    ).toBeUndefined();
  });
});
