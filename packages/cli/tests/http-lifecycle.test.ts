import { type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { connect } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  run,
  setupWorkspace,
  spawnBinder,
  teardownWorkspace,
} from "./setup.ts";
import { stopServer } from "./http-helpers.ts";

const readListeningUrl = (server: ChildProcess): Promise<URL> =>
  new Promise((resolve, reject) => {
    let output = "";
    server.stderr?.on("data", (chunk) => {
      output += chunk.toString();
      const url = output.match(/Listening on (http:\S+)\s/)?.[1];
      if (url) resolve(new URL(url));
    });
    server.once("close", () =>
      reject(new Error(`HTTP server did not start:\n${output}`)),
    );
  });

describe("HTTP server lifecycle", () => {
  let dir: string;
  let server: ChildProcess;
  let url: URL;

  beforeAll(async () => {
    dir = await setupWorkspace();
    server = spawnBinder("http", {
      cwd: dir,
      args: ["--port", "0", "--no-static"],
    });
    url = await readListeningUrl(server);
  }, 30_000);

  afterAll(async () => {
    await stopServer(server);
    await teardownWorkspace(dir);
  });

  it("server on port 0 accepts requests at the URL it reports", async () => {
    const res = await fetch(new URL("/api/records", url));
    expect(res.status).toBe(200);
  });

  it("port that is already in use ends the command with an error", async () => {
    const { exitCode, stderr } = await run(
      ["http", "--port", url.port, "--no-static"],
      { cwd: dir },
    );
    expect(exitCode).toBe(1);
    expect(stderr).toContain(`Cannot listen on 127.0.0.1:${url.port}`);
  });

  it("request that takes longer than the idle timeout is answered before the server stops", async () => {
    const idleServer = spawnBinder("http", {
      cwd: dir,
      args: ["--port", "0", "--no-static", "--idle-timeout", "1s"],
    });
    const exited = once(idleServer, "exit");
    const idleUrl = await readListeningUrl(idleServer);

    const socket = connect(Number(idleUrl.port), idleUrl.hostname);
    await once(socket, "connect");
    socket.write(
      "POST /api/transactions HTTP/1.1\r\nHost: localhost\r\nContent-Length: 2\r\n\r\n[",
    );
    await Bun.sleep(2_000);
    socket.write("]");
    const [response] = await once(socket, "data");
    expect(String(response)).toStartWith("HTTP/1.1 400");

    expect(await exited).toEqual([0, null]);
    socket.destroy();
  }, 15_000);

  const expectIdleTimeoutRejected = async (value: string) => {
    const { exitCode, stderr } = await run(
      ["http", "--port", "0", "--no-static", "--idle-timeout", value],
      { cwd: dir },
    );
    expect(exitCode).toBe(1);
    expect(stderr).toContain(`Invalid --idle-timeout '${value}'`);
  };

  it("idle timeout without a time unit is rejected", () =>
    expectIdleTimeoutRejected("10"));

  it("idle timeout of zero is rejected", () => expectIdleTimeoutRejected("0s"));

  it("idle timeout above the maximum is rejected", () =>
    expectIdleTimeoutRejected("597h"));

  // Bun keeps the connection open, so only the built CLI on Node can pass.
  it.skipIf(!process.env.BINDER_CLI)(
    "request that never completes does not block the shutdown",
    async () => {
      const socket = connect(Number(url.port), url.hostname);
      socket.on("error", () => {});
      await once(socket, "connect");
      socket.write(
        "POST /api/transactions HTTP/1.1\r\nHost: localhost\r\nContent-Length: 10\r\n\r\n{",
      );
      // A completed request on a second connection shows that the server has had
      // the opportunity to read the first one.
      await fetch(new URL("/api/records", url));

      const exited = once(server, "exit");
      server.kill("SIGTERM");
      expect(await exited).toEqual([0, null]);
    },
    15_000,
  );
});
