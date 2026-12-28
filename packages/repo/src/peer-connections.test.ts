import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { throwIfError } from "@binder/utils";
import "@binder/utils/tests";
import { type Database, openDb } from "./db.ts";
import { type KnowledgeGraph, openKnowledgeGraph } from "./knowledge-graph.ts";
import type { EntityKey, TransactionInput } from "./model";
import { mockTask1Uid } from "./model/record.mock.ts";
import { mockTransactionInitInput } from "./model/transaction-input.mock.ts";

const fieldInput = (key: string): TransactionInput => ({
  author: "test",
  configs: [
    { type: "Field", key: key as EntityKey, name: key, dataType: "plaintext" },
  ],
});

describe("peer connections to one database file", () => {
  let dir: string;
  let connections: Database[];
  let reader: KnowledgeGraph;
  let writer: KnowledgeGraph;

  const connect = (options?: { readonly: boolean }): KnowledgeGraph => {
    const db = throwIfError(
      openDb({
        path: join(dir, "binder.db"),
        migrate: !options?.readonly,
        ...options,
      }),
    );
    connections.push(db);
    return openKnowledgeGraph(db);
  };

  const addField = async (kg: KnowledgeGraph, key: string) =>
    throwIfError(await kg.update(fieldInput(key)));

  const customFields = async (kg: KnowledgeGraph): Promise<string[]> =>
    Object.keys(throwIfError(await kg.getRecordSchema()).fields).filter((key) =>
      key.startsWith("peer"),
    );

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "binder-peer-test-"));
    connections = [];
    writer = connect();
    reader = connect();
    throwIfError(await writer.update(mockTransactionInitInput));
    // Fill the reader's cache before the peer commits.
    expect(await customFields(reader)).toEqual([]);
  });

  afterEach(() => {
    for (const db of connections) db.$client.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("schema includes a field that a peer added", async () => {
    await addField(writer, "peerNote");

    expect(await customFields(reader)).toEqual(["peerNote"]);
  });

  it("search accepts a filter on a field that a peer added", async () => {
    await addField(writer, "peerNote");
    throwIfError(
      await writer.update({
        author: "test",
        records: [{ $ref: mockTask1Uid, peerNote: "from peer" }],
      }),
    );

    const result = throwIfError(
      await reader.search({ filters: { peerNote: "from peer" } }),
    );
    expect(result.items).toEqual([
      expect.objectContaining({ uid: mockTask1Uid, peerNote: "from peer" }),
    ]);
  });

  it("schema follows a peer that reuses a rolled back transaction id", async () => {
    const reverted = await addField(writer, "peerReverted");
    expect(await customFields(reader)).toEqual(["peerReverted"]);

    throwIfError(await writer.rollback(1));
    const replacement = await addField(writer, "peerReplacement");

    expect(replacement.id).toBe(reverted.id);
    expect(await customFields(reader)).toEqual(["peerReplacement"]);
  });

  it("read-only connection sees a field that a peer added", async () => {
    const readonlyReader = connect({ readonly: true });
    expect(await customFields(readonlyReader)).toEqual([]);

    await addField(writer, "peerNote");

    expect(await customFields(readonlyReader)).toEqual(["peerNote"]);
  });

  it("processed inputs leave the schema unchanged", async () => {
    const uncommittedField = fieldInput("peerUncommitted");
    const inputThatLoadsUncommittedSchema = fieldInput("peerSecond");
    throwIfError(
      await reader.process([uncommittedField, inputThatLoadsUncommittedSchema]),
    );

    expect(await customFields(reader)).toEqual([]);
  });

  it("schema is reused after a peer previews a field without committing it", async () => {
    const cached = throwIfError(await reader.getRecordSchema());

    throwIfError(await writer.process([fieldInput("peerPreview")]));

    expect(throwIfError(await reader.getRecordSchema())).toBe(cached);
  });
});
