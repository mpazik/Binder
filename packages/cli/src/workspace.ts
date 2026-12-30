import { resolve } from "node:path";
import process from "node:process";
import { fail, isErr, noop, ok, type ResultAsync } from "@binder/utils";
import type { TransactionInput } from "@binder/repo";
import { type AppConfig, findBinderRoot } from "./config.ts";
import { initializeFullRuntime, initializeMinimalRuntime } from "./runtime.ts";
import { isBun, isBundled } from "./environment.ts";
import type { LogLevel } from "./log.ts";
import {
  parseWorkspaceRoot,
  requireWorkspaceAt,
} from "./lib/workspace-root.ts";
import { createStages, type Stages } from "./lib/stages.ts";
import type { WorkspaceGraph } from "./lib/workspace-graph.ts";
import {
  type UpdateOutcome,
  updateWithWarnings,
} from "./lib/update-with-warnings.ts";

// Minimal re-export surface so scripts importing the bundled entry don't need
// to resolve @binder/* themselves.
export { isErr, ok } from "@binder/utils";
export { createTransactionInput } from "@binder/repo";
export type {
  EditedStage,
  Stage,
  StageEdit,
  Stages,
  StageSummary,
} from "./lib/stages.ts";
export type {
  UpdateOutcome,
  UpdateWarning,
} from "./lib/update-with-warnings.ts";
export type { WorkspaceGraph } from "./lib/workspace-graph.ts";

/** Without `root`, `BINDER_WORKSPACE` wins, then the walk up from `cwd`. */
type WorkspaceLocation =
  | {
      /** Must be absolute. `BINDER_WORKSPACE` and ancestors are ignored. */
      root: string;
      cwd?: never;
    }
  | { root?: never; cwd?: string };

export type OpenWorkspaceOptions = WorkspaceLocation & {
  logLevel?: LogLevel;
  /**
   * Identifies the client (script, agent, service) opening the workspace.
   * Must be kebab-case (lowercase letters, digits, single hyphens). Used
   * verbatim as transaction provenance (the repo `source`) and as the log
   * file stem (`<clientId>.log`), so it is validated, never rewritten — an
   * invalid id fails the open.
   */
  clientId?: string;
};

// Kebab-case: clientId is used unescaped as both a log filename and tx provenance.
const CLIENT_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type WorkspaceHandle = {
  /**
   * `Err` means that nothing was committed. After `Ok`, do not submit the input
   * again, even when there are warnings.
   */
  update: (input: TransactionInput) => ResultAsync<UpdateOutcome>;
  /** `kg.update()` commits in the same way but does not return the warnings. */
  kg: WorkspaceGraph;
  stages: Stages;
  config: AppConfig;
  /** Safe to call more than once. */
  close: () => Promise<void>;
};

const resolveRoot = async (
  options: OpenWorkspaceOptions = {},
): ResultAsync<string> => {
  // An explicit `root: undefined` must fail: treating it as omitted would open
  // whichever workspace the environment selects.
  if ("root" in options) {
    const { root, cwd } = options;
    const parsed = parseWorkspaceRoot(root);
    if (isErr(parsed)) return parsed;
    if (cwd !== undefined)
      return fail(
        "invalid-workspace-root",
        "Pass either `root` or `cwd`, not both",
        { data: { root, cwd } },
      );
    return parsed;
  }

  const { cwd } = options;
  const fromEnv = process.env.BINDER_WORKSPACE;
  if (fromEnv) return ok(resolve(fromEnv));

  const start = cwd ? resolve(cwd) : process.cwd();
  const found = await findBinderRoot(start);
  if (isErr(found)) return found;
  if (!found.data)
    return fail(
      "workspace-not-found",
      `No Binder workspace found by walking up from ${start}`,
      { data: { start } },
    );
  return ok(found.data);
};

export const openWorkspace = async (
  options?: OpenWorkspaceOptions,
): ResultAsync<WorkspaceHandle> => {
  if (isBundled() && isBun)
    return fail(
      "unsupported-runtime",
      "Binder workspaces can only be opened from Node.js, not from Bun",
      { suggestion: "Run this program with Node.js 22.12 or later" },
    );

  const clientId = options?.clientId;
  if (clientId !== undefined && !CLIENT_ID_PATTERN.test(clientId)) {
    return fail(
      "invalid-client-id",
      `Client id "${clientId}" must be kebab-case (lowercase letters, digits, single hyphens).`,
      { data: { clientId } },
    );
  }

  const rootResult = await resolveRoot(options);
  if (isErr(rootResult)) return rootResult;
  const root = rootResult.data;

  // The runtime creates log and data directories before it opens the repo, so
  // a wrong root must fail here to leave no files behind.
  const presentResult = requireWorkspaceAt(root);
  if (isErr(presentResult)) return presentResult;

  const minResult = await initializeMinimalRuntime({
    telemetryNotice: false,
    handleProcessErrors: false,
    logLevel: options?.logLevel,
  });
  if (isErr(minResult)) return minResult;

  const { runtime: minRuntime, close: closeMinimal } = minResult.data;

  // Per-client log file derived from the (validated) clientId, separate from
  // the interactive cli.log; falls back to a shared library.log when absent.
  minRuntime.logFile = clientId ? `${clientId}.log` : "library.log";

  const fullResult = await initializeFullRuntime(
    minRuntime,
    root,
    // The defaults print to stderr. A library leaves that choice to its caller,
    // who receives both problems as warnings from `update()`.
    { onFilesDiverged: noop, onRenderFailed: noop },
    { source: clientId },
  );
  if (isErr(fullResult)) {
    closeMinimal();
    return fullResult;
  }

  const { runtime, close: closeFull } = fullResult.data;

  let closed = false;
  // Async because the repo db close is async. Idempotent via the once-guard.
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    closeFull();
    closeMinimal();
  };

  return ok({
    update: (input) => updateWithWarnings(runtime.kg, input),
    kg: runtime.kg,
    stages: createStages(runtime),
    config: runtime.config,
    close,
  });
};
