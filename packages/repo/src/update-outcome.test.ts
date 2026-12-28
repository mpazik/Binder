import { beforeEach, describe, expect, it } from "bun:test";
import { fail, throwIfError } from "@binder/utils";
import "@binder/utils/tests";
import { getTestDatabase } from "./db.mock";
import type { Database } from "./db.ts";
import {
  type KnowledgeGraphCallbacks,
  openKnowledgeGraph,
  type SubscriberErrorReporter,
} from "./knowledge-graph.ts";
import type { RecordType } from "./model/record.ts";
import { mockTransactionInitInput } from "./model/transaction-input.mock.ts";

describe("update outcome after the commit", () => {
  let db: Database;
  let reported: string[];

  const reportTo =
    (label: string): SubscriberErrorReporter =>
    (error, { event, subscriber }) => {
      reported.push(`${label}:${event}:${subscriber}:${error.message}`);
    };

  const open = (options?: {
    callbacks?: KnowledgeGraphCallbacks;
    onSubscriberError?: SubscriberErrorReporter;
  }) =>
    openKnowledgeGraph(db, {
      onSubscriberError: reportTo("instance"),
      ...options,
    });

  const throwing = (message: string) => () => {
    // eslint-disable-next-line no-restricted-syntax
    throw new Error(message);
  };

  const assertCommittedWithReports = async (
    kg: ReturnType<typeof open>,
    expected: string[],
  ) => {
    const transaction = throwIfError(
      await kg.update(mockTransactionInitInput, {
        onSubscriberError: reportTo("call"),
      }),
    );
    expect(throwIfError(await kg.version()).id).toBe(transaction.id);
    expect(reported).toEqual(expected);
  };

  beforeEach(() => {
    db = getTestDatabase();
    reported = [];
  });

  it("failed subscriber is reported to the graph owner and to the caller", async () => {
    const kg = open();
    kg.onCommit(undefined, () => fail("disk-full", "disk full"), "journal");

    await assertCommittedWithReports(kg, [
      "instance:commit:journal:disk full",
      "call:commit:journal:disk full",
    ]);
  });

  it("crash in a subscriber filter is reported and keeps the commit", async () => {
    const kg = open();
    kg.onTransaction(throwing("bad filter"), () => {}, "hook");

    await assertCommittedWithReports(kg, [
      "instance:transaction:hook:bad filter",
      "call:transaction:hook:bad filter",
    ]);
  });

  it("crash in the after-commit callback is reported and keeps the commit", async () => {
    const kg = open({
      callbacks: { afterCommit: async () => throwing("bad callback")() },
    });

    await assertCommittedWithReports(kg, [
      "instance:commit:afterCommit:bad callback",
      "call:commit:afterCommit:bad callback",
    ]);
  });

  it("crash in the graph owner's error reporter keeps the commit and the caller's report", async () => {
    const kg = open({ onSubscriberError: throwing("bad reporter") });
    kg.onCommit(undefined, () => fail("disk-full", "disk full"), "journal");

    await assertCommittedWithReports(kg, ["call:commit:journal:disk full"]);
  });

  it("record of an unknown type is rejected without a commit or a report", async () => {
    const kg = open();
    kg.onCommit(undefined, () => fail("disk-full", "disk full"), "journal");

    const result = await kg.update(
      {
        author: "test",
        records: [{ type: "Missing" as RecordType, title: "Rejected" }],
      },
      { onSubscriberError: reportTo("call") },
    );

    expect(result).toBeErr();
    expect(Number(throwIfError(await kg.version()).id)).toBe(0);
    expect(reported).toEqual([]);
  });

  it("crash in the after-rollback callback is reported and keeps the rollback", async () => {
    const kg = open({
      callbacks: { afterRollback: async () => throwing("bad callback")() },
    });
    throwIfError(await kg.update(mockTransactionInitInput));

    throwIfError(await kg.rollback(1));

    expect(Number(throwIfError(await kg.version()).id)).toBe(0);
    expect(reported).toEqual(["instance:rollback:afterRollback:bad callback"]);
  });
});
