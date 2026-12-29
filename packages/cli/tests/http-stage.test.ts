import { type ChildProcess } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { setupWorkspace, spawnBinder, teardownWorkspace } from "./setup.ts";
import { readListeningUrl, stopServer } from "./http-helpers.ts";

describe("stages over HTTP", () => {
  let dir: string;
  let server: ChildProcess;
  let base: string;

  beforeAll(async () => {
    dir = await setupWorkspace();
    server = spawnBinder("http", { cwd: dir, args: ["--port", "0"] });
    base = (await readListeningUrl(server)).origin;
  }, 30_000);

  afterAll(async () => {
    await stopServer(server);
    await teardownWorkspace(dir);
  });

  const send = async (
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: any }> => {
    const res = await fetch(`${base}/api${path}`, {
      method,
      ...(body !== undefined && {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };

  const getVersionId = async () => (await send("GET", "/version")).body.id;

  const getHash = async (stage: string): Promise<string> =>
    (await send("GET", `/stages/${stage}`)).body.hash;

  it("stage built by several requests is refused while the workspace has a newer value, then becomes one commit", async () => {
    const changed = "task-implement-auth";
    const start = await getVersionId();

    const created = await send("PATCH", "/stages/travel", {
      author: "agent",
      message: "Plan the trip",
      records: [{ type: "Task", key: "holiday", title: "Plan" }],
    });
    expect(created).toMatchObject({
      status: 200,
      body: { author: "agent", records: [{ key: "holiday", title: "Plan" }] },
    });
    await send("PATCH", "/stages/travel", {
      records: [
        { $ref: "holiday", status: "active" },
        { $ref: changed, title: "Mine" },
      ],
    });
    const invalid = await send("PATCH", "/stages/travel", {
      records: [{ $ref: "holiday", status: "missing" }],
    });
    expect(invalid).toMatchObject({
      status: 400,
      body: { errors: [{ index: 0, field: "status" }] },
    });

    expect(await send("GET", "/stages")).toEqual({
      status: 200,
      body: [
        {
          name: "travel",
          hash: await getHash("travel"),
          author: "agent",
          message: "Plan the trip",
          records: 2,
          configs: 0,
        },
      ],
    });
    expect(await send("GET", "/stages/travel/records/holiday")).toMatchObject({
      status: 200,
      body: { title: "Plan", status: "active" },
    });
    const staged = { filters: { type: "Task", title: "Plan" } };
    expect(
      await send("POST", "/stages/travel/records/search", staged),
    ).toMatchObject({ status: 200, body: { items: [{ key: "holiday" }] } });
    expect(await send("POST", "/records/search", staged)).toMatchObject({
      status: 200,
      body: { items: [] },
    });
    expect((await send("GET", "/records/holiday")).status).toBe(404);
    expect((await send("POST", "/stages/travel/validate")).status).toBe(200);
    expect(await getVersionId()).toBe(start);

    await send("POST", "/transactions", {
      records: [{ $ref: changed, title: "Theirs" }],
    });
    const conflicting = { hash: await getHash("travel") };
    for (const action of ["validate", "apply"])
      expect(
        await send("POST", `/stages/travel/${action}`, conflicting),
      ).toMatchObject({
        status: 409,
        body: { key: "stage-conflict", errors: [{ field: "title" }] },
      });
    const settled = await send("PATCH", "/stages/travel", {
      records: [{ $ref: changed, title: "Mine" }],
    });

    const { hash } = settled.body;
    expect(await send("POST", "/stages/travel/apply", { hash })).toMatchObject({
      status: 201,
      body: {
        id: start + 2,
        author: "agent",
        message: "Plan the trip",
        warnings: [],
      },
    });
    expect((await send("GET", `/records/${changed}`)).body.title).toBe("Mine");
    expect((await send("GET", "/stages")).body).toEqual([]);
    expect(await send("POST", "/stages/travel/apply", { hash })).toMatchObject({
      status: 404,
      body: { key: "stage-not-found" },
    });
  });

  it("apply is refused without a hash and when the stage changed after it was read", async () => {
    const start = await getVersionId();
    await send("PATCH", "/stages/reviewed", {
      records: [{ type: "Task", key: "reviewed", title: "Seen" }],
    });
    const hash = await getHash("reviewed");
    await send("PATCH", "/stages/reviewed", {
      records: [{ $ref: "reviewed", title: "Not seen" }],
    });

    expect(await send("POST", "/stages/reviewed/apply", {})).toMatchObject({
      status: 400,
      body: { error: expect.stringContaining("hash") },
    });
    expect(
      await send("POST", "/stages/reviewed/apply", { hash }),
    ).toMatchObject({ status: 409, body: { key: "stage-changed" } });
    expect(await getVersionId()).toBe(start);
    expect((await send("GET", "/stages/reviewed")).status).toBe(200);
  });

  it("edit and discard with the hash of an older version leave the newer stage unchanged", async () => {
    const first = await send("PATCH", "/stages/shared", {
      records: [{ type: "Task", key: "shared", title: "First" }],
    });
    const second = await send("PATCH", "/stages/shared", {
      hash: first.body.hash,
      records: [{ $ref: "shared", title: "Second" }],
    });
    expect(second).toMatchObject({
      status: 200,
      body: { records: [{ title: "Second" }] },
    });

    const refused = { status: 409, body: { key: "stage-changed" } };
    expect(
      await send("PATCH", "/stages/shared", {
        hash: first.body.hash,
        records: [{ $ref: "shared", title: "Stale" }],
      }),
    ).toMatchObject(refused);
    expect(
      await send("DELETE", `/stages/shared?hash=${first.body.hash}`),
    ).toMatchObject(refused);
    expect(await send("GET", "/stages/shared")).toEqual(second);
    expect(
      await send("DELETE", `/stages/shared?hash=${second.body.hash}`),
    ).toEqual({ status: 204, body: null });
  });

  it("edit with an older workspace version is refused and keeps the conflict, and with the latest version settles it", async () => {
    const changed = "task-create-api";
    const stage = await send("PATCH", "/stages/unseen", {
      records: [{ $ref: changed, title: "Mine" }],
    });
    const seen = (await send("GET", "/version")).body.hash;
    await send("POST", "/transactions", {
      records: [{ $ref: changed, title: "Theirs" }],
    });
    const edit = { records: [{ $ref: changed, title: "Mine again" }] };

    expect(
      await send("PATCH", "/stages/unseen", { ...edit, previous: seen }),
    ).toMatchObject({ status: 409, body: { key: "version-mismatch" } });
    expect(await send("GET", "/stages/unseen")).toEqual(stage);
    expect((await send("POST", "/stages/unseen/validate")).status).toBe(409);

    const latest = (await send("GET", "/version")).body.hash;
    expect(
      await send("PATCH", "/stages/unseen", { ...edit, previous: latest }),
    ).toMatchObject({
      status: 200,
      body: { records: [{ title: "Mine again" }] },
    });
    expect((await send("POST", "/stages/unseen/validate")).status).toBe(200);
    await send("DELETE", "/stages/unseen");
  });

  it("edit of a stage that changes a deleted record is refused until that change is unstaged", async () => {
    await send("POST", "/transactions", {
      records: [{ type: "Task", key: "short-lived", title: "Short" }],
    });
    const { uid } = (await send("GET", "/records/short-lived")).body;
    await send("PATCH", "/stages/orphan", {
      message: "Plan",
      records: [
        { $ref: uid, title: "Changed" },
        { type: "Task", key: "kept", title: "Kept" },
      ],
    });
    await send("POST", "/transactions", {
      records: [{ $ref: uid, $delete: true }],
    });
    const edit = { message: "", records: [{ $ref: "kept", title: "Edited" }] };
    expect((await send("PATCH", "/stages/orphan", edit)).status).toBe(500);
    expect(
      await send("PATCH", "/stages/orphan", { unstage: ["kept-not"] }),
    ).toMatchObject({ status: 404, body: { key: "stage-change-not-found" } });

    const { status, body } = await send("PATCH", "/stages/orphan", {
      ...edit,
      unstage: [uid],
    });
    expect({ status, message: body.message, records: body.records }).toEqual({
      status: 200,
      message: undefined,
      records: [expect.objectContaining({ key: "kept", title: "Edited" })],
    });
    expect(
      (await send("POST", "/stages/orphan/apply", { hash: body.hash })).status,
    ).toBe(201);
  });

  it("edit with a hash does not bring back a stage that was applied", async () => {
    const { body } = await send("PATCH", "/stages/finished", {
      records: [{ type: "Task", key: "finished", title: "Finished" }],
    });
    await send("POST", "/stages/finished/apply", { hash: body.hash });

    expect(
      await send("PATCH", "/stages/finished", {
        hash: body.hash,
        records: [{ $ref: "finished", title: "Late" }],
      }),
    ).toMatchObject({ status: 404, body: { key: "stage-not-found" } });
    expect((await send("GET", "/stages/finished")).status).toBe(404);
  });

  it("field added in a stage is in the schema and config of that stage only", async () => {
    const edited = await send("PATCH", "/stages/fields", {
      configs: [{ type: "Field", key: "budget", dataType: "integer" }],
    });
    expect(edited.status).toBe(200);
    const readField = async (path: string) => {
      const schema = await send("GET", `${path}/schema`);
      const list = await send("GET", `${path}/config`);
      return {
        inSchema: "budget" in schema.body.fields,
        inList: list.body.items.some(
          ({ key }: { key: string }) => key === "budget",
        ),
        status: (await send("GET", `${path}/config/budget`)).status,
      };
    };

    expect(await readField("/stages/fields")).toEqual({
      inSchema: true,
      inList: true,
      status: 200,
    });
    expect(await readField("")).toEqual({
      inSchema: false,
      inList: false,
      status: 404,
    });
    expect(
      (await send("GET", "/stages/fields/records?type=Task")).body,
    ).toEqual((await send("GET", "/records?type=Task")).body);
  });

  it("schema of a stage that does not exist is refused", async () => {
    expect(await send("GET", "/stages/missing/schema")).toMatchObject({
      status: 404,
      body: { key: "stage-not-found" },
    });
  });

  it("requests at the same time keep every edit and read staged values only from the stage", async () => {
    const start = await getVersionId();
    const keys = Array.from({ length: 8 }, (_, index) => `parallel-${index}`);
    await send("PATCH", "/stages/parallel", {
      records: [{ type: "Task", key: "staged-only", title: "Staged" }],
    });

    const statuses = await Promise.all(
      keys.map(async (key) => {
        const [edit, staged, workspace] = await Promise.all([
          send("PATCH", "/stages/parallel", {
            records: [{ type: "Task", key, title: key }],
          }),
          send("GET", "/stages/parallel/records/staged-only"),
          send("GET", "/records/staged-only"),
        ]);
        return [edit.status, staged.status, workspace.status];
      }),
    );

    expect(statuses).toEqual(keys.map(() => [200, 200, 404]));
    const { records } = (await send("GET", "/stages/parallel")).body;
    expect(records.map(({ key }: { key: string }) => key).sort()).toEqual([
      ...keys,
      "staged-only",
    ]);
    expect(await getVersionId()).toBe(start);
  });

  it("discarded stage is removed without a commit", async () => {
    const start = await getVersionId();
    await send("PATCH", "/stages/unused", {
      records: [{ type: "Task", key: "never-saved", title: "Never saved" }],
    });

    expect(await send("DELETE", "/stages/unused")).toEqual({
      status: 204,
      body: null,
    });
    expect((await send("GET", "/stages/unused")).status).toBe(404);
    expect(await getVersionId()).toBe(start);
  });

  it("web page of another origin cannot apply a stage", async () => {
    const start = await getVersionId();
    await send("PATCH", "/stages/guarded", {
      records: [{ type: "Task", key: "guarded", title: "Guarded" }],
    });

    const res = await fetch(`${base}/api/stages/guarded/apply`, {
      method: "POST",
      headers: {
        Origin: "https://other-site.example",
        "Content-Type": "text/plain",
      },
      body: JSON.stringify({ hash: await getHash("guarded") }),
    });

    expect(res.status).toBe(403);
    expect(await getVersionId()).toBe(start);
  });

  it("stage name that is a path is refused", async () => {
    expect(
      await send("PATCH", `/stages/${encodeURIComponent("../config")}`, {
        records: [],
      }),
    ).toMatchObject({ status: 400, body: { key: "invalid-stage-name" } });
  });
});
