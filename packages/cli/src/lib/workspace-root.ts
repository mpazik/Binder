import { existsSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { fail, ok, type Result } from "@binder/utils";
import { BINDER_DIR, CONFIG_FILE } from "../config.ts";

export const parseWorkspaceRoot = (root: unknown): Result<string> => {
  if (typeof root !== "string" || !isAbsolute(root))
    return fail(
      "invalid-workspace-root",
      `Workspace root must be an absolute path, got ${JSON.stringify(root)}`,
      { data: { root } },
    );
  return ok(resolve(root));
};

export const requireWorkspaceAt = (root: string): Result<string> => {
  const configPath = join(root, BINDER_DIR, CONFIG_FILE);
  if (!existsSync(configPath))
    return fail(
      "workspace-not-found",
      `No Binder workspace at ${root} (missing ${configPath})`,
      { data: { root, configPath } },
    );
  return ok(root);
};
