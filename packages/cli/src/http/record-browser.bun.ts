// The CLI build replaces imports of this file with record-browser.node.ts.
import { cp, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isErr, ok, okVoid, type ResultAsync, tryCatch } from "@binder/utils";

const sourceDir = join(import.meta.dir, "browser");
const staticFiles = ["index.html", "style.css", "logo.png", "favicon.svg"];

export const buildRecordBrowser = async (outdir: string): ResultAsync<void> => {
  const built = await tryCatch(async () => {
    await Bun.build({
      entrypoints: [join(sourceDir, "app.js")],
      outdir,
      target: "browser",
      conditions: ["binder-source"],
      minify: true,
      define: { "process.env.NODE_ENV": '"production"' },
    });
    for (const file of staticFiles)
      await cp(join(sourceDir, file), join(outdir, file));
    await cp(
      Bun.resolveSync("@binder.do/react/styles.css", import.meta.dir),
      join(outdir, "editor.css"),
    );
  });
  return isErr(built) ? built : okVoid;
};

export const getRecordBrowserDir = async (): ResultAsync<string> => {
  const outdir = await tryCatch(mkdtemp(join(tmpdir(), "binder-browser-")));
  if (isErr(outdir)) return outdir;
  const built = await buildRecordBrowser(outdir.data);
  return isErr(built) ? built : ok(outdir.data);
};
