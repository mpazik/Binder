import { once } from "node:events";
import { existsSync } from "node:fs";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { binderDir, run, spawnBinder } from "./setup.ts";
import { readListeningUrl, stopServer } from "./http-helpers.ts";

const SERVER_FLAGS = ["--port", "0", "--static", "./web"];

describe("binder http --root", () => {
  let base: string;
  let a: string;
  let b: string;
  let outside: string;
  let pluginLog: string;
  let hookLog: string;
  let env: Record<string, string>;

  const readLines = async (path: string): Promise<string[]> =>
    existsSync(path)
      ? (await readFile(path, "utf-8")).trimEnd().split("\n")
      : [];

  const readTree = async (dir: string): Promise<Record<string, string>> => {
    const entries = await readdir(dir, {
      recursive: true,
      withFileTypes: true,
    });
    const files: Record<string, string> = {};
    for (const entry of entries) {
      const path = join(entry.parentPath, entry.name);
      files[path] = entry.isFile() ? await readFile(path, "base64") : "";
    }
    return files;
  };

  const createWorkspace = async (name: string): Promise<string> => {
    const root = join(base, name);
    await mkdir(join(root, "web"), { recursive: true });
    const init = await run(
      ["init", "--blueprint", "none", "--author", "test", "-q"],
      { cwd: root, env },
    );
    expect(init).toMatchObject({ exitCode: 0 });

    await writeFile(join(root, "web", "index.html"), `site ${name}`);
    const plugin = join(root, "plugin.mjs");
    await writeFile(
      plugin,
      `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(pluginLog)}, "${name}\\n");
export default { name: "marker-${name}" };
`,
    );
    const config = `
plugins: [${JSON.stringify(plugin)}]
hooks:
  - name: record
    command: echo "${name} $(pwd) $BINDER_WORKSPACE" >> '${hookLog}'
`;
    await appendFile(join(root, binderDir, "config.yaml"), config);
    // The CLI run from source reads plugin commands from `.binder` only.
    if (binderDir !== ".binder") {
      await mkdir(join(root, ".binder"));
      await writeFile(join(root, ".binder", "config.yaml"), config);
    }
    return root;
  };

  beforeEach(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), "binder-http-root-")));
    // A workspace above the fixture would receive writes from a wrong lookup.
    for (let dir = base; dir !== dirname(dir); dir = dirname(dir)) {
      expect(existsSync(join(dir, ".binder"))).toBe(false);
      expect(existsSync(join(dir, ".binder-dev"))).toBe(false);
    }
    pluginLog = join(base, "plugins.log");
    hookLog = join(base, "hooks.log");
    outside = join(base, "outside");
    await mkdir(outside);
    env = {
      HOME: join(base, "home"),
      XDG_CONFIG_HOME: join(base, "home", "config"),
      XDG_STATE_HOME: join(base, "home", "state"),
      BINDER_WORKSPACE: join(base, "a"),
      DO_NOT_TRACK: "1",
    };
    a = await createWorkspace("a");
    b = await createWorkspace("b");
  }, 30_000);

  afterEach(async () => {
    if (base) await rm(base, { recursive: true, force: true });
  });

  const assertServesB = async (cwd: string, args: string[]) => {
    const treeOfA = await readTree(a);
    const [command, ...rest] = args;
    const server = spawnBinder(command!, { cwd, env, args: rest });
    // eslint-disable-next-line no-restricted-syntax -- stops the server when an assertion fails
    try {
      const url = await readListeningUrl(server);
      const page = await fetch(url);
      const saved = await fetch(new URL("/api/transactions", url), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          configs: [{ type: "Field", key: "color", dataType: "plaintext" }],
        }),
      });
      expect({
        page: await page.text(),
        saved: saved.status,
        plugins: [...new Set(await readLines(pluginLog))],
        hooks: await readLines(hookLog),
      }).toEqual({
        page: "site b",
        saved: 201,
        plugins: ["b"],
        hooks: [`b ${b} ${b}`],
      });
    } finally {
      await stopServer(server);
    }
    const journal = join(b, binderDir, "data", "transactions.jsonl");
    expect(await readFile(journal, "utf-8")).toContain('"color"');
    expect(await readTree(a)).toEqual(treeOfA);
    expect(await readdir(outside)).toEqual([]);
  };

  const assertRefused = async (
    args: string[],
    expected: { exitCode: number; error: string },
  ) => {
    const treeOfA = await readTree(a);
    const treeOfB = await readTree(b);
    const result = await run([...args, ...SERVER_FLAGS], { cwd: a, env });
    expect(result.stderr).toContain(expected.error);
    expect({
      exitCode: result.exitCode,
      stdout: result.stdout,
      plugins: await readLines(pluginLog),
    }).toEqual({ exitCode: expected.exitCode, stdout: "", plugins: [] });
    expect(await readTree(a)).toEqual(treeOfA);
    expect(await readTree(b)).toEqual(treeOfB);
  };

  it(
    "started in another workspace serves only the root",
    () => assertServesB(a, ["http", "--root", b, ...SERVER_FLAGS]),
    30_000,
  );

  it(
    "started outside any workspace serves the root",
    () => assertServesB(outside, ["http", `--root=${b}`, ...SERVER_FLAGS]),
    30_000,
  );

  it(
    "options before the command select the same root",
    () =>
      assertServesB(a, [
        "--log-level",
        "info",
        "-q=false",
        "--root",
        b,
        "http",
        ...SERVER_FLAGS,
      ]),
    30_000,
  );

  it(
    "absolute root with a parent segment and a final slash is normalized",
    () => assertServesB(a, ["http", ...SERVER_FLAGS, "--root", `${a}/../b/`]),
    30_000,
  );

  it("server of the root refuses a request without a token and stops when idle", async () => {
    const server = spawnBinder("http", {
      cwd: a,
      env,
      args: [
        ...["--root", b, "--port", "0"],
        ...["--auth", "--no-static", "--idle-timeout", "1s"],
      ],
    });
    let stdout = "";
    server.stdout!.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    const exited = once(server, "close");
    const url = await readListeningUrl(server);
    const withoutToken = await fetch(new URL("/api/version", url));

    expect(await exited).toEqual([0, null]);
    expect(withoutToken.status).toBe(401);
    expect(JSON.parse(stdout)).toEqual({
      url: url.origin,
      token: expect.any(String),
    });
    expect([...new Set(await readLines(pluginLog))]).toEqual(["b"]);
  }, 30_000);

  it("directory inside a workspace is refused instead of serving the ancestor", async () => {
    const nested = join(a, "nested");
    await mkdir(nested);
    await assertRefused(["http", "--root", nested], {
      exitCode: 1,
      error: `No Binder workspace at ${nested}`,
    });
  });

  it("workspace directory without a config is refused", async () => {
    const partial = join(a, "partial");
    await mkdir(join(partial, binderDir), { recursive: true });
    await assertRefused(["http", "--root", partial], {
      exitCode: 1,
      error: `No Binder workspace at ${partial}`,
    });
  });

  it("directory that does not exist is refused and not created", async () => {
    const missing = join(a, "missing");
    await assertRefused(["http", "--root", missing], {
      exitCode: 1,
      error: `No Binder workspace at ${missing}`,
    });
  });

  it("relative root is refused", () =>
    assertRefused(["http", "--root", "../b"], {
      exitCode: 2,
      error: "Workspace root must be an absolute path",
    }));

  it("empty root is refused", () =>
    assertRefused(["http", "--root="], {
      exitCode: 2,
      error: "Workspace root must be an absolute path",
    }));

  it("root without a value is refused", () =>
    assertRefused(["http", "--root"], {
      exitCode: 2,
      error: "Workspace root must be an absolute path",
    }));

  it("--no-root is refused", () =>
    assertRefused(["http", "--no-root"], {
      exitCode: 2,
      error: "Workspace root must be an absolute path",
    }));

  it("root given twice is refused, also around the command", () =>
    assertRefused(["--root", b, "http", "--root", b], {
      exitCode: 2,
      error: "Pass --root only once",
    }));

  it("root together with --cwd is refused", () =>
    assertRefused(["http", "--root", b, "--cwd", b], {
      exitCode: 2,
      error: "Pass either --root or --cwd, not both",
    }));

  it("root together with -C before the command is refused", () =>
    assertRefused(["-C", b, "http", "--root", b], {
      exitCode: 2,
      error: "Pass either --root or --cwd, not both",
    }));

  it("root after -- is refused instead of being ignored", () =>
    assertRefused(["http", "--", "--root", b], {
      exitCode: 2,
      error: "Pass --root before --",
    }));

  it("auth flag before the command is refused after loading only the plugins of the root", async () => {
    const result = await run(["--auth", "http", "--root", b], { cwd: a, env });
    expect({
      exitCode: result.exitCode,
      plugins: await readLines(pluginLog),
    }).toEqual({ exitCode: 2, plugins: ["b"] });
  });

  describe("other command lines", () => {
    it("without --root, the server uses the workspace of the current directory", async () => {
      const server = spawnBinder("http", { cwd: a, env, args: SERVER_FLAGS });
      const url = await readListeningUrl(server);
      const page = await (await fetch(url)).text();
      await stopServer(server);
      expect({
        page,
        plugins: [...new Set(await readLines(pluginLog))],
      }).toEqual({ page: "site a", plugins: ["a"] });
    }, 30_000);

    it("another command does not accept --root", async () => {
      const result = await run(["search", "--root", b], { cwd: a, env });
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain("Unknown argument: root");
    });

    const writeEchoScript = async () => {
      const scripts = join(a, binderDir, "scripts");
      await mkdir(scripts);
      await writeFile(
        join(scripts, "echo-args.mjs"),
        `console.log(JSON.stringify([process.cwd(), ...process.argv.slice(2)]));`,
      );
    };

    it("root option after the name of a run script belongs to the script", async () => {
      await writeEchoScript();
      const result = await run(
        ["run", "echo-args", "http", "--root", "relative"],
        { cwd: a, env },
      );
      expect(JSON.parse(result.stdout)).toEqual([
        a,
        "http",
        "--root",
        "relative",
      ]);
    });

    it("script called by its name receives --root", async () => {
      await writeEchoScript();
      const result = await run(["echo-args", "http", "--root", "relative"], {
        cwd: a,
        env,
      });
      expect(JSON.parse(result.stdout)).toEqual([
        a,
        "http",
        "--root",
        "relative",
      ]);
    });
  });
});
