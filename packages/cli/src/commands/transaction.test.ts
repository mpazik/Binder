import { beforeEach, describe, expect, it } from "bun:test";
import { throwIfError } from "@binder/utils";
import "@binder/utils/tests";
import { mockTransactionInitInput } from "@binder/repo/mocks";
import { createMockRuntimeContextWithDb } from "../runtime.mock.ts";
import type { RuntimeContextWithDb } from "../runtime.ts";
import { createUi } from "../cli/ui.ts";
import { transactionLogHandler } from "./transaction.ts";

describe("transactionLogHandler", () => {
  let ctx: RuntimeContextWithDb;

  beforeEach(async () => {
    ctx = await createMockRuntimeContextWithDb();
    throwIfError(await ctx.kg.update(mockTransactionInitInput));
  });

  const check = async (
    args: { format: string; oneline?: boolean },
    expected: RegExp[],
  ) => {
    const stdout: string[] = [];
    const ui = {
      ...createUi(),
      println: (...msg: string[]) => stdout.push(msg.join(" ")),
    };

    const result = await transactionLogHandler({ ...ctx, ui, args });

    expect(result).toBeOk();
    expect(stdout).toEqual(expected.map((line) => expect.stringMatching(line)));
  };

  const onelineLog = [
    /^#1 jTkxtwzG \(test-user\) 2024-01-01T00:00:00\.000Z - 3 records, \d+ configs$/,
  ];

  it("prints one line per transaction with --format oneline", async () => {
    await check({ format: "oneline" }, onelineLog);
  });

  it("--oneline overrides the concise format", async () => {
    await check({ format: "concise", oneline: true }, onelineLog);
  });
});
