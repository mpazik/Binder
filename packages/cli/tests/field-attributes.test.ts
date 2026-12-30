import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { stringify } from "yaml";
import {
  binderDir,
  createRunHelpers,
  run,
  setupWorkspace,
  spawnBinder,
  teardownWorkspace,
} from "./setup.ts";
import { readListeningUrl, stopServer } from "./http-helpers.ts";

const workspaceEntry = process.env.BINDER_CLI
  ? "@binder.do/cli/workspace"
  : new URL("../src/workspace.ts", import.meta.url).href;

const attributes = ["comment", "index"];
const configs = [
  { type: "Field", key: "comment", dataType: "plaintext" },
  { type: "Field", key: "index", dataType: "integer" },
  {
    type: "Field",
    key: "labels",
    dataType: "plaintext",
    allowMultiple: true,
    attributes,
  },
  {
    type: "Field",
    key: "scores",
    dataType: "integer",
    allowMultiple: true,
    attributes,
  },
  { type: "Field", key: "score", dataType: "integer", attributes },
  {
    type: "Type",
    key: "Page",
    fields: ["title", "labels", "scores", "score"],
  },
  {
    type: "View",
    key: "page-view",
    preamble: ["score"],
    viewContent: "# {title}\n\n{labels}\n",
  },
  {
    type: "Navigation",
    key: "nav-pages",
    path: "pages/{key}",
    where: { type: "Page" },
    view: "page-view",
  },
  {
    type: "Navigation",
    key: "nav-pages-yaml",
    path: "pages-yaml/{key}",
    where: { type: "Page" },
    includes: { key: true, title: true, labels: true, score: true },
  },
];

describe("field attributes", () => {
  let dir: string;
  const { check, checkError } = createRunHelpers(() => dir);

  const read = async (key = "page") => {
    const { stdout } = await run(["read", key, "--format", "json"], {
      cwd: dir,
    });
    return JSON.parse(stdout);
  };
  const checkRecord = async (expected: Record<string, unknown>) =>
    expect(await read()).toMatchObject(expected);
  const findKeys = async (query: string) => {
    const { stdout } = await run(
      ["search", "type=Page", query, "--format", "jsonl"],
      { cwd: dir },
    );
    return stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line).key);
  };

  beforeAll(async () => {
    dir = await setupWorkspace({ docs: true });
    const file = join(dir, "schema.yaml");
    await writeFile(file, stringify([{ configs }]));
    await check(["tx", "import", file]);
    await check(["create", "Page", "page", "title=Page"]);
  }, 30_000);

  afterAll(() => teardownWorkspace(dir));

  beforeEach(() =>
    check(["update", "page", "labels=[title, rating]", "score=5"]),
  );

  it("comment and index changed on the command line survive undo and redo", async () => {
    await check([
      "update",
      "page",
      "labels:rating={comment: From Max}",
      "score:first={index: 2}",
    ]);
    const patched = {
      labels: ["title", ["rating", { comment: "From Max" }]],
      score: [5, { index: 2 }],
    };
    await checkRecord(patched);

    await check(["update", "page", "labels:1={comment: null, index: 1}"]);
    await checkRecord({ labels: ["title", ["rating", { index: 1 }]] });
    await check(["undo"]);
    await checkRecord(patched);
    await check(["undo"]);
    await checkRecord({ labels: ["title", "rating"], score: 5 });
    await check(["redo"]);
    await checkRecord(patched);
  }, 30_000);

  it("value added with an index stays after the other values are removed", async () => {
    await check(["update", "page", "labels:rating={comment: From Max}"]);
    await check(["update", "page", "labels+=[new, {index: 3}]"]);
    await check(["update", "page", "labels-=rating"]);
    await check(["update", "page", "labels:first--"]);
    await checkRecord({ labels: [["new", { index: 3 }]] });
  }, 30_000);

  it("quoted number selects the value and not the position", async () => {
    await check(["update", "page", "scores=[1, 5]"]);
    await check(["update", "page", 'scores:"5"={comment: best}']);
    await checkRecord({ scores: [1, [5, { comment: "best" }]] });
  }, 30_000);

  const checkFoundAroundComment = async (query: string) => {
    expect(await findKeys(query)).toEqual(["page"]);
    await check([
      "update",
      "page",
      "labels:rating={comment: From Max}",
      "score:first={comment: From Max}",
    ]);
    expect(await findKeys(query)).toEqual(["page"]);
  };

  it(
    "filter by a label finds the page before and after the label gets a comment",
    () => checkFoundAroundComment("labels=rating"),
    20_000,
  );

  it(
    "score at the lower limit is found before and after it gets a comment",
    () => checkFoundAroundComment("score>=5"),
    20_000,
  );

  it(
    "text of a label is found before and after the label gets a comment",
    () => checkFoundAroundComment("rating"),
    20_000,
  );

  it("search for the text of a comment finds nothing", async () => {
    await check(["update", "page", "labels:rating={comment: From Max}"]);
    expect(await findKeys("Max")).toEqual([]);
  }, 20_000);

  it("index for one of two equal values is refused without a position", async () => {
    await check(["update", "page", "labels=[a, b, a]"]);
    await checkError(["update", "page", "labels:a={index: 1}"], {
      stderr: "positions 0, 2",
    });
    await check(["update", "page", "labels:last={index: 1}"]);
    await checkRecord({ labels: ["a", "b", ["a", { index: 1 }]] });
  }, 20_000);

  it.each([
    ["labels:rating={index: first}", "labels.index"],
    ["labels:rating={unknown: 1}", "labels.unknown"],
    ["score=[5, {unknown: 1}]", "score.unknown"],
  ])(
    "new title sent together with %s is refused",
    async (patch, stderr) => {
      await checkError(["update", "page", "title=Changed", patch], { stderr });
      await checkRecord({
        title: "Page",
        labels: ["title", "rating"],
        score: 5,
      });
    },
    20_000,
  );

  it("new comment on a value is listed in the transaction log", async () => {
    await check(["update", "page", "labels:rating={comment: From Max}"]);
    await check(["tx", "log", "--limit", "1", "--format", "full"], (output) => {
      expect(output).toContain('[patch] "rating"');
      expect(output).toContain('comment: "From Max"');
    });
  }, 20_000);

  it("attributes staged by three commands are saved when the stage is applied", async () => {
    const stage = ["--stage", "notes"];
    await check(["update", "page", "labels:rating={index: 1}", ...stage]);
    await check(["update", "page", "labels:title={index: 0}", ...stage]);
    await check(["update", "page", "score:first={comment: x}", ...stage]);
    await checkRecord({ labels: ["title", "rating"], score: 5 });

    await check(["stage", "apply", "notes"]);
    await checkRecord({
      labels: [
        ["title", { index: 0 }],
        ["rating", { index: 1 }],
      ],
      score: [5, { comment: "x" }],
    });
  }, 30_000);

  it("Markdown and YAML sync keep attributes of unchanged values", async () => {
    await check([
      "update",
      "page",
      "labels:rating={comment: From Max}",
      "score:first={comment: x}",
    ]);
    const file = join(dir, "docs", "pages", "page.md");
    const content = await readFile(file, "utf-8");
    expect(content).toContain("title\nrating");

    await writeFile(
      file,
      content.replace("# Page", "# Renamed").replace("title\n", "heading\n"),
    );
    await check(["docs", "sync"]);
    await checkRecord({
      title: "Renamed",
      labels: [["rating", { comment: "From Max" }], "heading"],
      score: [5, { comment: "x" }],
    });

    const yamlFile = join(dir, "docs", "pages-yaml", "page.yaml");
    const yaml = await readFile(yamlFile, "utf-8");
    expect(yaml).toContain("comment: From Max");
    await writeFile(
      yamlFile,
      yaml.replace("From Max", "Checked").replace("Renamed", "Page"),
    );
    await check(["docs", "sync"]);
    await checkRecord({
      title: "Page",
      labels: ["heading", ["rating", { comment: "Checked" }]],
    });
    await check(["docs", "lint"]);
  }, 30_000);

  it("HTTP API and the workspace library save and return attributes", async () => {
    const server = spawnBinder("http", { cwd: dir, args: ["--port", "0"] });
    const url = await readListeningUrl(server);
    const post = (records: unknown[]) =>
      fetch(new URL("/api/transactions", url), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ records }),
      });

    const saved = await post([
      { $ref: "page", labels: ["patch", "rating", { index: 7 }] },
    ]);
    expect(saved.status).toBe(201);
    const rejected = await post([
      { $ref: "page", labels: ["patch", "rating", { unknown: 7 }] },
    ]);
    expect(rejected.ok).toBe(false);
    const fetched = await fetch(new URL("/api/records/page", url));
    expect(await fetched.json()).toMatchObject({
      labels: ["title", ["rating", { index: 7 }]],
    });
    await stopServer(server);

    const scripts = join(dir, binderDir, "scripts");
    await mkdir(scripts, { recursive: true });
    await writeFile(
      join(scripts, "attributes.ts"),
      `
import { openWorkspace, isErr } from ${JSON.stringify(workspaceEntry)};
const throwIfError = (result) => {
  if (isErr(result)) throw new Error(JSON.stringify(result.error));
  return result.data;
};
const { kg, close } = throwIfError(await openWorkspace({ clientId: "test" }));
throwIfError(await kg.update({
  author: "test",
  records: [{ $ref: "page", score: ["patch", 5, { comment: "script" }] }],
}));
const found = throwIfError(await kg.search({ filters: { score: 5, labels: "rating" } }));
console.log(JSON.stringify(found.items.map(({ labels, score }) => ({ labels, score }))));
await close();
`,
    );
    const { stdout, stderr } = await run(["run", "attributes"], { cwd: dir });
    expect({ stderr, items: JSON.parse(stdout) }).toEqual({
      stderr: "",
      items: [
        {
          labels: ["title", ["rating", { index: 7 }]],
          score: [5, { comment: "script" }],
        },
      ],
    });
  }, 30_000);
});
