import { type ChildProcess } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  binderDir,
  run,
  setupWorkspace,
  spawnBinder,
  teardownWorkspace,
} from "./setup.ts";
import { provisionHono, stopServer } from "./http-helpers.ts";

type Connection = { url: string; token: string };

const readConnection = (server: ChildProcess): Promise<Connection> =>
  new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    server.stdout?.on("data", (chunk) => {
      stdout += chunk.toString();
      const line = stdout.match(/^\{"url":.*\}$/m)?.[0];
      if (line) resolve(JSON.parse(line) as Connection);
    });
    server.stderr?.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    server.once("close", () =>
      reject(new Error(`HTTP server did not start:\n${stderr}`)),
    );
  });

const SERVER_MODULE = `import { Hono } from "hono";
export default () => new Hono().get("/custom", (c) => c.text("custom"));
`;

describe("HTTP server with --auth", () => {
  let dir: string;
  let server: ChildProcess;
  let connection: Connection;

  const request = (path: string, init?: RequestInit) =>
    fetch(connection.url + path, init);

  const authorized = () => ({
    headers: { Authorization: `Bearer ${connection.token}` },
  });

  beforeAll(async () => {
    dir = await setupWorkspace();
    const web = join(dir, "web");
    await mkdir(web);
    await writeFile(join(web, "index.html"), "<h1>static</h1>");
    await writeFile(join(web, "server.ts"), SERVER_MODULE);
    await provisionHono(dir);
    server = spawnBinder("http", {
      cwd: dir,
      args: ["--auth", "--quiet", "--port", "0", "--static", "web"],
    });
    connection = await readConnection(server);
  }, 30_000);

  afterAll(async () => {
    await stopServer(server);
    await teardownWorkspace(dir);
  });

  it("request with the printed token is accepted", async () => {
    const api = await request("/api/records", authorized());
    expect(api.status).toBe(200);
    const custom = await request("/custom", authorized());
    expect(await custom.text()).toBe("custom");
    const page = await request("/", authorized());
    expect(await page.text()).toContain("static");
  });

  it("request without the token is rejected on API, server.ts and static paths", async () => {
    for (const path of ["/api/records", "/custom", "/", "/unknown"]) {
      const res = await request(path);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({
        error: "Missing or invalid bearer token",
      });
    }
  });

  it("transaction with a wrong token is rejected and not saved", async () => {
    const res = await request("/api/transactions", {
      method: "POST",
      headers: { Authorization: "Bearer wrong" },
      body: JSON.stringify({
        records: [{ type: "Task", key: "not-saved", title: "Not saved" }],
      }),
    });
    expect(res.status).toBe(401);
    const record = await request("/api/records/not-saved", authorized());
    expect(record.status).toBe(404);
  });

  it("read of a saved transaction is rejected without a valid token and accepted with it", async () => {
    const saved = await request("/api/transactions", {
      method: "POST",
      ...authorized(),
      body: JSON.stringify({
        records: [{ type: "Task", title: "Read with a token" }],
      }),
    });
    const { hash } = (await saved.json()) as { hash: string };
    const path = `/api/transactions/${hash}`;
    const wrong = { headers: { Authorization: "Bearer wrong" } };

    for (const init of [undefined, wrong]) {
      const refused = await request(path, init);
      expect(refused.status).toBe(401);
      expect(await refused.json()).toEqual({
        error: "Missing or invalid bearer token",
      });
    }
    const read = await request(path, authorized());
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ hash });
  });

  it("token is not written to the log", async () => {
    const log = await readFile(join(dir, binderDir, "logs/http.log"), "utf8");
    expect(log).toContain("HTTP server listening");
    expect(log).not.toContain(connection.token);
  });

  it("token passed as a value is a usage error", async () => {
    const { exitCode, stdout } = await run(
      ["http", "--auth", "my-token", "--port", "0", "--no-static"],
      { cwd: dir },
    );
    expect(exitCode).not.toBe(0);
    expect(stdout).toBe("");
  });
});
