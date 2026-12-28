import { describe, expect, it } from "bun:test";

describe("@binder/repo/model", () => {
  it("bundles for the browser", async () => {
    const result = await Bun.build({
      entrypoints: [Bun.resolveSync("@binder/repo/model", import.meta.dir)],
      target: "browser",
      throw: false,
    });

    expect({ success: result.success, logs: result.logs.map(String) }).toEqual({
      success: true,
      logs: [],
    });
  });
});
