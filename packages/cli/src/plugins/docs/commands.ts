import type { Argv } from "yargs";
import type { NamespaceEditable } from "@binder/repo";
import {
  type ErrorObject,
  fail,
  isErr,
  ok,
  okVoid,
  type ResultAsync,
} from "@binder/utils";
import {
  type CommandHandlerWithDb,
  type RuntimeContextWithDb,
  runtimeWithDb,
} from "../../runtime";
import { createDivergedError, renderDocs } from "../../document/repository";
import { extractModifiedFileChanges } from "../../document/change-extractor";
import {
  findNavigationItemByPath,
  findStoredViewErrors,
  loadNavigation,
} from "../../document/navigation";
import {
  acceptSyncedFormatting,
  type SyncedFormatting,
  getRelativeSnapshotPath,
  namespaceFromSnapshotPath,
  resolveSnapshotPath,
  snapshotRootForNamespace,
} from "../../lib/snapshot";
import type { ValidationError } from "../../validation/index";
import { validateDocument } from "../../validation/index";
import { getDocumentFileType, parseDocument } from "../../document/document";
import { createPathMatcher } from "../../utils/file";
import { types } from "../../cli/types";
import { resolveTransactionDisplayKey, type Ui } from "../../cli/ui";

export const warnDivergedFiles = (ui: Ui, paths: string[]): void => {
  const { message, suggestion } = createDivergedError(paths);
  ui.warning(`${message}\n${suggestion}`);
};

export const formatRenderFailure = ({ message }: ErrorObject): string =>
  `Binder could not update all files after this change.\n${message}`;

export const docsRenderHandler: CommandHandlerWithDb<{
  force?: boolean;
}> = async (context) => {
  const { ui, args } = context;
  const result = await renderDocs({ ...context, force: args.force ?? false });
  if (isErr(result)) return result;

  if (result.data.divergedPaths.length > 0) {
    warnDivergedFiles(ui, result.data.divergedPaths);
  } else {
    ui.success("Documentation and configuration files rendered successfully");
  }

  return okVoid;
};

export const docsSyncHandler: CommandHandlerWithDb<{
  path?: string;
}> = async (ctx) => {
  const { kg, ui, args, log, config } = ctx;
  const resolvedPath = args.path
    ? resolveSnapshotPath(args.path, config.paths)
    : undefined;
  const formatting: SyncedFormatting[] = [];
  const syncResult = await extractModifiedFileChanges(
    ctx,
    resolvedPath,
    log,
    formatting,
  );
  if (isErr(syncResult)) return syncResult;

  const accepted = await acceptSyncedFormatting(ctx.db, formatting);
  if (isErr(accepted)) return accepted;

  if (syncResult.data === null) {
    ui.info("No changes detected");
    return ok({ telemetry: { record_count: 0, config_count: 0 } });
  }

  const updateResult = await kg.update(syncResult.data);
  if (isErr(updateResult)) return updateResult;

  const resolved = await resolveTransactionDisplayKey(kg, updateResult.data);
  ui.block(() => {
    ui.printRawTransaction(resolved);
  });
  ui.success("Synchronized successfully");
  return ok({
    telemetry: {
      record_count: syncResult.data.records?.length ?? 0,
      config_count: syncResult.data.configs?.length ?? 0,
    },
  });
};

const lintNamespace = async <N extends NamespaceEditable>(
  { fs, ui, config, kg }: RuntimeContextWithDb,
  namespace: N,
  scanPath: string,
): ResultAsync<{ errors: number; warnings: number }> => {
  const ruleConfig = config.validation?.rules ?? {};
  const schemaResult = await kg.getSchema(namespace);
  if (isErr(schemaResult)) return schemaResult;

  let currentFile = "";
  const printDiagnostic = (
    relativePath: string,
    diagnostic: ValidationError,
  ) => {
    if (currentFile !== relativePath) {
      ui.println(`\n${relativePath}:`);
      currentFile = relativePath;
    }
    const location = `${diagnostic.range.start.line + 1}:${diagnostic.range.start.character + 1}`;
    ui.println(
      `  ${location} ${diagnostic.severity} ${diagnostic.message} (${diagnostic.code})`,
    );
  };

  const navigationResult = await loadNavigation(kg, namespace);
  if (isErr(navigationResult)) return navigationResult;

  const shouldInclude =
    namespace === "record"
      ? createPathMatcher({ include: config.include, exclude: config.exclude })
      : () => true;

  let errors = 0;
  let warnings = 0;

  for await (const filePath of fs.scan(scanPath)) {
    const fileType = getDocumentFileType(filePath);
    if (fileType === undefined) continue;

    const relativePath = getRelativeSnapshotPath(filePath, config.paths);
    if (!shouldInclude(relativePath)) continue;

    const navigationItem = findNavigationItemByPath(
      navigationResult.data,
      relativePath,
    );
    if (!navigationItem) continue;

    const contentResult = await fs.readFile(filePath);
    if (isErr(contentResult)) {
      ui.println(`  error ${contentResult.error.message ?? "Unknown error"}`);
      errors += 1;
      continue;
    }

    const content = parseDocument(contentResult.data, fileType);
    const result = await validateDocument(content, {
      filePath,
      navigationItem,
      namespace,
      schema: schemaResult.data,
      ruleConfig,
      kg,
    });

    for (const diagnostic of result.errors) {
      printDiagnostic(relativePath, diagnostic);
    }
    for (const diagnostic of result.warnings) {
      printDiagnostic(relativePath, diagnostic);
    }

    errors += result.errors.length;
    warnings += result.warnings.length;
  }

  return ok({ errors, warnings });
};

const lintViews = async ({
  ui,
  kg,
  views,
}: RuntimeContextWithDb): ResultAsync<{ errors: number }> => {
  const schemaResult = await kg.getRecordSchema();
  if (isErr(schemaResult)) return schemaResult;
  const viewsResult = await views();
  if (isErr(viewsResult)) return viewsResult;
  const navigationResult = await loadNavigation(kg);
  if (isErr(navigationResult)) return navigationResult;

  const errors = findStoredViewErrors(
    schemaResult.data,
    viewsResult.data,
    navigationResult.data,
  );
  if (errors.length > 0) ui.println("\nViews:");
  for (const { message, key } of errors)
    ui.println(`  error ${message} (${key})`);
  return ok({ errors: errors.length });
};

export const docsLintHandler: CommandHandlerWithDb<{
  path?: string;
  all?: boolean;
  config?: boolean;
}> = async (context) => {
  const { ui, config, args } = context;

  if (args.all && args.config) {
    return fail("invalid-args", "Cannot use --all and --config flags together");
  }

  if (args.path && (args.all || args.config)) {
    return fail(
      "invalid-args",
      "Cannot specify path with --all or --config flags",
    );
  }

  let toLint: [NamespaceEditable, string][];

  if (args.path) {
    const absolutePath = resolveSnapshotPath(args.path, config.paths);
    const namespace = namespaceFromSnapshotPath(absolutePath, config.paths);
    if (!namespace) {
      return fail(
        "invalid-path",
        `Path is outside known directories: ${args.path}`,
      );
    }
    toLint = [[namespace, absolutePath]];
  } else {
    const namespaces: NamespaceEditable[] = args.all
      ? ["record", "config"]
      : args.config
        ? ["config"]
        : ["record"];
    toLint = namespaces.map((ns) => [
      ns,
      snapshotRootForNamespace(ns, config.paths),
    ]);
  }

  let totalErrors = 0;
  let totalWarnings = 0;

  for (const [namespace, scanPath] of toLint) {
    const result = await lintNamespace(context, namespace, scanPath);
    if (isErr(result)) return result;

    totalErrors += result.data.errors;
    totalWarnings += result.data.warnings;
  }

  if (!args.path) {
    const viewsResult = await lintViews(context);
    if (isErr(viewsResult)) return viewsResult;
    totalErrors += viewsResult.data.errors;
  }

  if (totalErrors > 0 || totalWarnings > 0) {
    ui.warning(
      `Found ${totalErrors} error${totalErrors === 1 ? "" : "s"} and ${totalWarnings} warning${totalWarnings === 1 ? "" : "s"}`,
    );
    if (totalErrors > 0) {
      return fail("validation-failed", "Validation failed with errors");
    }
    return ok(undefined);
  }

  return ok("No validation issues found");
};

export const DocsCommand = types({
  command: "docs <command>",
  describe: "manage documentation",
  builder: (yargs: Argv) => {
    return yargs
      .command(
        types({
          command: "render",
          describe: "render documents to markdown files",
          builder: (yargs: Argv) => {
            return yargs.option("force", {
              describe:
                "overwrite files that have diverged from the database state",
              type: "boolean",
              default: false,
            });
          },
          handler: runtimeWithDb(docsRenderHandler),
        }),
      )
      .command(
        types({
          command: "sync [path]",
          describe:
            "synchronize files with the knowledge graph (file, directory, or all modified files)",
          builder: (yargs: Argv) => {
            return yargs.positional("path", {
              describe:
                "path to file or directory (omit to sync all modified files)",
              type: "string",
              demandOption: false,
            });
          },
          handler: runtimeWithDb(docsSyncHandler),
        }),
      )
      .command(
        types({
          command: "lint [path]",
          describe: "validate YAML and Markdown files, and the stored views",
          builder: (yargs: Argv) => {
            return yargs
              .positional("path", {
                describe:
                  "path to file or directory to validate (defaults to docs directory)",
                type: "string",
              })
              .option("all", {
                describe: "validate both docs and config files",
                type: "boolean",
                default: false,
              })
              .option("config", {
                describe: "validate config files (.binder directory)",
                type: "boolean",
                default: false,
              });
          },
          handler: runtimeWithDb(docsLintHandler),
        }),
      )
      .demandCommand(1, "You need to specify a subcommand: render, sync, lint");
  },
  handler: async () => {},
});
