import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import "@binder/utils/tests";
import { BINDER_DIR, CONFIG_FILE } from "../config.ts";
import { selectHttpRoot } from "./http.ts";

describe("selectHttpRoot", () => {
  let root: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "binder-select-root-"));
    await mkdir(join(root, BINDER_DIR));
    await writeFile(join(root, BINDER_DIR, CONFIG_FILE), "");
    await mkdir(join(root, "partial", BINDER_DIR), { recursive: true });
  });

  afterAll(() => rm(root, { recursive: true, force: true }));

  const assertSelected = (argv: string[], expected: string | undefined) => {
    expect(selectHttpRoot(argv)).toBeOkWith(expected);
  };

  const assertRefused = (argv: string[], message: string) => {
    expect(selectHttpRoot(argv)).toBeErrWithMessage(message);
  };

  it("global options and root before the command select the root", () =>
    assertSelected(
      ["--log-level", "info", "-q", "--root", root, "http"],
      root,
    ));

  it("absolute root with a parent segment and a final slash is normalized", () =>
    assertSelected(["http", "--root", `${root}/partial/../`], root));

  it("workspace directory without a config is refused", () => {
    const partial = join(root, "partial");
    assertRefused(
      ["http", "--root", partial],
      `No Binder workspace at ${partial} (missing ${join(partial, BINDER_DIR, CONFIG_FILE)})`,
    );
  });

  it("empty root is refused", () =>
    assertRefused(
      ["http", "--root="],
      'Workspace root must be an absolute path, got ""',
    ));

  it("root without a value is refused", () =>
    assertRefused(
      ["http", "--root", "--port", "0"],
      'Workspace root must be an absolute path, got ""',
    ));

  it("negated root is refused instead of selecting the current workspace", () =>
    assertRefused(
      ["http", "--no-root"],
      "Workspace root must be an absolute path, got false",
    ));

  it("root given before and after the command is refused", () =>
    assertRefused(
      ["--root", root, "http", "--root", root],
      "Pass --root only once",
    ));

  it("root together with --cwd is refused", () =>
    assertRefused(
      ["http", "--root", root, "--cwd", root],
      "Pass either --root or --cwd, not both",
    ));

  it("root together with the short form of --cwd before the command is refused", () =>
    assertRefused(
      ["-C", root, "http", "--root", root],
      "Pass either --root or --cwd, not both",
    ));

  it("root after -- is refused instead of being ignored", () =>
    assertRefused(["http", "--", "--root", root], "Pass --root before --"));

  it("root option of a script named after the command is left to the script", () =>
    assertSelected(["run", "http", "--root", "relative"], undefined));

  it("incomplete root does not fail shell completion", () =>
    assertSelected(
      ["--get-yargs-completions", "binder", "http", "--root", ""],
      undefined,
    ));
});
