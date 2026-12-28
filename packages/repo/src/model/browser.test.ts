import { describe, expect, it } from "bun:test";

const checkBrowserBuild = async (specifier: string) => {
  const result = await Bun.build({
    entrypoints: [Bun.resolveSync(specifier, import.meta.dir)],
    target: "browser",
    throw: false,
  });

  expect({ success: result.success, logs: result.logs.map(String) }).toEqual({
    success: true,
    logs: [],
  });
};

describe("browser-safe exports of @binder/repo", () => {
  it("Browser app that imports the model builds without server-only modules", () =>
    checkBrowserBuild("@binder/repo/model"));

  it("Browser app that imports the validation builds without server-only modules", () =>
    checkBrowserBuild("@binder/repo/validation"));
});
