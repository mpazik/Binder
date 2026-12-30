import {
  createError,
  type ErrorObject,
  fail,
  isErr,
  ok,
  type ResultAsync,
} from "@binder/utils";
import type { NamespaceEditable } from "@binder/repo";
import type { RuntimeContextWithDb } from "../runtime.ts";
import { cleanupOrphanSnapshots, type SnapshotMode } from "../lib/snapshot.ts";
import {
  CONFIG_NAVIGATION_ITEMS,
  loadNavigation,
  type NavigationItem,
  renderNavigation,
} from "./navigation.ts";
import { createIsAccounted } from "./change-extractor.ts";

export type RenderDocsResult = {
  modifiedPaths: string[];
  divergedPaths: string[];
};

export const createDivergedError = (paths: string[]): ErrorObject =>
  createError(
    "docs-diverged",
    [
      `Kept ${paths.length} file(s) with changes that are not in the database:`,
      ...paths.map((path) => `  ${path}`),
    ].join("\n"),
    {
      suggestion:
        "Run 'binder docs sync' to import the changes, or 'binder docs render --force' to replace them with the database state.",
      data: { paths },
    },
  );

export type RenderDocsCtx = Pick<
  RuntimeContextWithDb,
  "db" | "kg" | "fs" | "log" | "config" | "views"
> & { force?: boolean };

export const renderDocs = async (
  ctx: RenderDocsCtx,
): ResultAsync<RenderDocsResult> => {
  const { db, kg, fs, log, views: loadViews, config, force } = ctx;
  const { paths } = config;

  const mode: SnapshotMode =
    force === true ? "force" : force === false ? "verify" : "fast";

  const navigationResult = await loadNavigation(kg);
  if (isErr(navigationResult)) return navigationResult;
  const viewsResult = await loadViews();
  if (isErr(viewsResult)) return viewsResult;

  const views = viewsResult.data;

  const renderNamespace = async (
    namespace: NamespaceEditable,
    navigationItems: NavigationItem[],
  ): ResultAsync<{
    modifiedPaths: string[];
    divergedPaths: string[];
    errors: ErrorObject[];
  }> => {
    const isAccounted = createIsAccounted(
      { fs, kg, config },
      navigationItems,
      namespace,
      views,
    );
    const renderResult = await renderNavigation(
      { db, kg, fs, paths, log, views, mode, namespace, isAccounted },
      navigationItems,
    );
    if (isErr(renderResult)) return renderResult;

    const cleanupResult = await cleanupOrphanSnapshots(
      db,
      fs,
      paths,
      renderResult.data.renderedPaths,
      namespace,
      { mode, isAccounted },
    );
    if (isErr(cleanupResult)) return cleanupResult;

    return ok({
      modifiedPaths: renderResult.data.modifiedPaths,
      divergedPaths: [
        ...renderResult.data.divergedPaths,
        ...cleanupResult.data,
      ],
      errors: renderResult.data.errors,
    });
  };

  const recordResult = await renderNamespace("record", navigationResult.data);
  if (isErr(recordResult)) return recordResult;
  const configResult = await renderNamespace("config", CONFIG_NAVIGATION_ITEMS);
  if (isErr(configResult)) return configResult;

  const divergedPaths = [
    ...recordResult.data.divergedPaths,
    ...configResult.data.divergedPaths,
  ];
  const errorByMessage = new Map(
    [...recordResult.data.errors, ...configResult.data.errors].map((error) => [
      error.message,
      error,
    ]),
  );
  const errors = [...errorByMessage.values()];
  if (errors.length > 0) {
    return fail(
      "render-partial",
      [
        `Render completed with ${errors.length} error(s):`,
        ...errors.map((error) => `  ${error.message}`),
        ...(divergedPaths.length > 0
          ? [createDivergedError(divergedPaths).message]
          : []),
      ].join("\n"),
      {
        suggestion:
          "Fix the reported errors, then run 'binder docs render' to update the files.",
        data: { errors, divergedPaths },
      },
    );
  }

  log.debug("renderDocs: complete");
  return ok({
    modifiedPaths: [
      ...recordResult.data.modifiedPaths,
      ...configResult.data.modifiedPaths,
    ],
    divergedPaths,
  });
};
