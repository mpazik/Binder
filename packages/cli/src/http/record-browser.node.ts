import { fileURLToPath } from "node:url";
import { ok, type ResultAsync } from "@binder/utils";

// The CLI build bundles this file into `dist/index.js`, so the path is relative
// to `dist`.
export const getRecordBrowserDir = async (): ResultAsync<string> =>
  ok(fileURLToPath(new URL("./public", import.meta.url)));
