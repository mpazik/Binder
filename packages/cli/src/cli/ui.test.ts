import { EOL } from "node:os";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createUi } from "./ui.ts";

describe("createUi", () => {
  const originalWrite = process.stderr.write;
  let stderr: string;

  beforeEach(() => {
    stderr = "";
    process.stderr.write = ((chunk: string) => {
      stderr += chunk;
      return true;
    }) as typeof process.stderr.write;
  });

  afterEach(() => {
    process.stderr.write = originalWrite;
  });

  type MessageMethod =
    "success" | "info" | "danger" | "heading" | "warning" | "error";

  const check = (
    input: { quiet: boolean; logs: [MessageMethod, string][] },
    expected: string[],
  ) => {
    const ui = createUi({ quiet: input.quiet });
    for (const [method, message] of input.logs) ui[method](message);
    expect(stderr).toBe(expected.map((line) => line + EOL).join(""));
  };

  describe("quiet", () => {
    it("status messages are dropped", () => {
      check(
        {
          quiet: true,
          logs: [
            ["success", "Created successfully"],
            ["info", "Run 'binder journal repair'"],
            ["danger", "Transaction chain broken"],
            ["heading", "Section"],
          ],
        },
        [],
      );
    });

    it("a warning is still printed", () => {
      check({ quiet: true, logs: [["warning", "Database is behind"]] }, [
        "warning: Database is behind",
      ]);
    });

    it("a warning inside a block is still printed", () => {
      const ui = createUi({ quiet: true });
      ui.block(() => {
        ui.warning("Database is behind");
        ui.info("Run 'binder journal repair'");
      });
      expect(stderr).toBe("warning: Database is behind" + EOL);
    });

    it("an error is still printed", () => {
      check({ quiet: true, logs: [["error", "Something went wrong"]] }, [
        "error: Something went wrong",
      ]);
    });
  });

  describe("not quiet", () => {
    it("prints status messages, warnings and errors", () => {
      check(
        {
          quiet: false,
          logs: [
            ["success", "Created successfully"],
            ["warning", "Database is behind"],
            ["error", "Something went wrong"],
          ],
        },
        [
          "Created successfully",
          "warning: Database is behind",
          "error: Something went wrong",
        ],
      );
    });
  });
});
