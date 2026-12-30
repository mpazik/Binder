import { dirname, isAbsolute, relative, resolve } from "path";
import { createHash } from "node:crypto";
import { and, eq, like } from "drizzle-orm";
import type {
  EntityUid,
  GraphVersion,
  NamespaceEditable,
  TransactionId,
} from "@binder/repo";
import {
  isErr,
  ok,
  type Result,
  type ResultAsync,
  tryCatch,
} from "@binder/utils";
import type { DatabaseCli } from "../db";
import { cliSnapshotMetadataTable } from "../db/schema.ts";
import { BINDER_DIR, type ConfigPaths } from "../config.ts";
import { createPathMatcher, type MatchOptions } from "../utils/file.ts";
import type { FileSystem } from "./filesystem.ts";

export type SnapshotMetadata = {
  id?: number;
  path: string;
  txId: TransactionId;
  entityUid: EntityUid | null;
  mtime: number;
  size: number;
  hash: string;
  inputHash?: string | null;
};

export const calculateSnapshotHash = async (
  fs: FileSystem,
  filePath: string,
): Promise<string> => {
  const hasher = createHash("sha256");
  for await (const chunk of fs.readFileStream(filePath)) {
    hasher.update(chunk);
  }
  return hasher.digest("hex");
};

export const calculateContentHash = (content: string): string =>
  createHash("sha256").update(content).digest("hex");

const upsertSnapshotMetadata = (
  db: DatabaseCli,
  metadata: {
    path: string;
    txId: TransactionId;
    entityUid: EntityUid | null;
    mtime: number;
    size: number;
    hash: string;
    inputHash?: string;
  },
): Result<void> => {
  // Any write without render inputs clears the stored input hash, so a later
  // render cannot skip a file whose content no longer matches its inputs.
  const inputHash = metadata.inputHash ?? null;
  return tryCatch(() => {
    db.insert(cliSnapshotMetadataTable)
      .values({ ...metadata, inputHash })
      .onConflictDoUpdate({
        target: cliSnapshotMetadataTable.path,
        set: {
          txId: metadata.txId,
          entityUid: metadata.entityUid,
          mtime: metadata.mtime,
          size: metadata.size,
          hash: metadata.hash,
          inputHash,
        },
      })
      .run();
  });
};

export const saveSnapshotMetadata = async (
  db: DatabaseCli,
  snapshots: SnapshotMetadata[],
): Promise<void> => {
  if (snapshots.length === 0) return;

  await db.insert(cliSnapshotMetadataTable).values(
    snapshots.map((snapshot) => ({
      path: snapshot.path,
      txId: snapshot.txId,
      entityUid: snapshot.entityUid,
      mtime: snapshot.mtime,
      size: snapshot.size,
      hash: snapshot.hash,
    })),
  );
};

export const getSnapshotMetadata = (
  db: DatabaseCli,
  scopePath?: string,
): Result<SnapshotMetadata[]> => {
  return tryCatch(() =>
    db
      .select()
      .from(cliSnapshotMetadataTable)
      .where(
        scopePath
          ? like(cliSnapshotMetadataTable.path, `${scopePath}%`)
          : undefined,
      )
      .all(),
  );
};

export const getSnapshotEntityUid = (
  db: DatabaseCli,
  path: string,
): EntityUid | undefined => {
  const row = db
    .select({ entityUid: cliSnapshotMetadataTable.entityUid })
    .from(cliSnapshotMetadataTable)
    .where(eq(cliSnapshotMetadataTable.path, path))
    .get();
  return row?.entityUid ?? undefined;
};

export type SnapshotChangeMetadata = { path: string } & (
  | {
      type: "untracked";
    }
  | {
      type: "outdated" | "updated";
      txId: TransactionId;
      entityUid: EntityUid | null;
    }
  | {
      type: "removed";
      txId: TransactionId;
      entityUid: EntityUid | null;
    }
);

export const snapshotRootForNamespace = (
  namespace: NamespaceEditable,
  paths: ConfigPaths,
): string => (namespace === "config" ? paths.binder : paths.docs);

export const namespaceFromSnapshotPath = (
  path: string,
  paths: ConfigPaths,
): NamespaceEditable | undefined => {
  const absolutePath = resolveSnapshotPath(path, paths);
  if (absolutePath.startsWith(paths.docs)) return "record";
  if (absolutePath.startsWith(paths.binder)) return "config";
};

export const resolveSnapshotPath = (
  userPath: string | undefined,
  paths: ConfigPaths,
): string => {
  if (!userPath) return paths.docs;
  if (isAbsolute(userPath)) return userPath;

  const docsDir = relative(paths.root, paths.docs);
  const isBinderPath =
    userPath === BINDER_DIR || userPath.startsWith(BINDER_DIR + "/");
  const isRootRelativeDocsPath =
    docsDir !== "" &&
    (userPath === docsDir || userPath.startsWith(`${docsDir}/`));

  return resolve(
    isBinderPath || isRootRelativeDocsPath ? paths.root : paths.docs,
    userPath,
  );
};

export const getRelativeSnapshotPath = (
  absolutePath: string,
  paths: ConfigPaths,
): string => {
  if (absolutePath.startsWith(paths.binder)) {
    return relative(paths.root, absolutePath);
  }
  return relative(paths.docs, absolutePath);
};

export const modifiedSnapshots = async (
  db: DatabaseCli,
  fs: FileSystem,
  paths: ConfigPaths,
  scopePath: string = paths.docs,
  options: MatchOptions = {},
): ResultAsync<SnapshotChangeMetadata[]> => {
  const allMetadataResult = getSnapshotMetadata(db, undefined);
  if (isErr(allMetadataResult)) return allMetadataResult;
  const allMetadata = allMetadataResult.data;

  const metadataByPath = new Map(allMetadata.map((m) => [m.path, m]));
  const seenPaths = new Set<string>();
  const shouldInclude = createPathMatcher(options);

  const checkFile = async (
    absolutePath: string,
  ): ResultAsync<SnapshotChangeMetadata | null> => {
    const snapshotPath = getRelativeSnapshotPath(absolutePath, paths);

    if (!shouldInclude(snapshotPath)) return ok(null);

    seenPaths.add(snapshotPath);
    const metadata = metadataByPath.get(snapshotPath);

    if (!metadata) {
      return ok({
        type: "untracked",
        path: snapshotPath,
      });
    }

    const statResult = fs.stat(absolutePath);
    if (isErr(statResult)) return statResult;
    if (statResult.data.size === metadata.size) {
      const hash = await calculateSnapshotHash(fs, absolutePath);
      if (hash === metadata.hash) return ok(null);
    }

    return ok({
      type: statResult.data.mtime > metadata.mtime ? "updated" : "outdated",
      path: snapshotPath,
      txId: metadata.txId,
      entityUid: metadata.entityUid,
    });
  };

  const scanResults: SnapshotChangeMetadata[] = [];

  const readdirResult = await fs.readdir(scopePath);

  if (isErr(readdirResult)) {
    const fileResult = await checkFile(scopePath);
    if (isErr(fileResult)) return fileResult;
    if (fileResult.data) scanResults.push(fileResult.data);
  } else {
    for await (const filePath of fs.scan(scopePath)) {
      const fileResult = await checkFile(filePath);
      if (isErr(fileResult)) return fileResult;
      if (fileResult.data) scanResults.push(fileResult.data);
    }
  }

  const scopePrefix = getRelativeSnapshotPath(scopePath, paths);

  const removedFiles: SnapshotChangeMetadata[] = [];
  for (const metadata of allMetadata) {
    if (seenPaths.has(metadata.path)) continue;
    if (!shouldInclude(metadata.path)) continue;

    // When scopePrefix is empty (docs root), exclude config files
    const isInScope =
      scopePrefix === ""
        ? !metadata.path.startsWith(BINDER_DIR)
        : metadata.path.startsWith(scopePrefix);

    if (isInScope) {
      removedFiles.push({
        type: "removed",
        path: metadata.path,
        txId: metadata.txId,
        entityUid: metadata.entityUid,
      });
    }
  }

  return ok([...scanResults, ...removedFiles]);
};

/**
 * Controls how saveSnapshot handles files that already exist on disk:
 * - `fast`: skip the file when the new content hash matches the stored
 *   snapshot, without reading the file (default)
 * - `verify`: also report `skipped-diverged` when the new content is unchanged
 *   but the file on disk differs from the snapshot
 * - `force`: overwrite diverged files to restore database state
 *
 * `fast` and `verify` never replace or delete a file whose content the
 * knowledge graph does not contain; see `checkReplacement`.
 */
export type SnapshotMode = "fast" | "verify" | "force";
export type SnapshotSaveResult = "written" | "skipped" | "skipped-diverged";

/**
 * Reports whether the knowledge graph already contains the file content, so
 * replacing or deleting the file loses nothing. Injected because only the
 * document layer can extract content, and `lib/` must not import it.
 */
export type IsAccounted = (file: {
  path: string;
  content: string;
  entityUid: EntityUid | null;
}) => Promise<boolean>;

/**
 * Sync never destroys field values that the knowledge graph does not contain.
 * Before a file is replaced or deleted, it must be missing, unchanged since
 * the last render, already equal to the new content, or accounted for by the
 * knowledge graph. See the "Guarantees" section of the `bidirectional-sync`
 * feature doc.
 */
const checkReplacement = async (
  fs: FileSystem,
  absolutePath: string,
  file: {
    path: string;
    entityUid: EntityUid | null;
    snapshot: SnapshotMetadata | undefined;
    newHash?: string;
  },
  isAccounted: IsAccounted,
): ResultAsync<{ safe: boolean; content?: string }> => {
  if (!(await fs.exists(absolutePath))) return ok({ safe: true });

  // A second edit may have the same size and timestamp as the synced one.
  const contentResult = await fs.readFile(absolutePath);
  if (isErr(contentResult)) return contentResult;
  const content = contentResult.data;
  const diskHash = calculateContentHash(content);
  const safe =
    diskHash === file.snapshot?.hash ||
    diskHash === file.newHash ||
    (await isAccounted({
      path: file.path,
      content,
      entityUid: file.entityUid,
    }));
  return ok({ safe, content });
};

export const findSnapshotRow = (db: DatabaseCli, snapshotPath: string) =>
  db
    .select()
    .from(cliSnapshotMetadataTable)
    .where(eq(cliSnapshotMetadataTable.path, snapshotPath))
    .get();

export type SyncedFormatting = Pick<
  SnapshotMetadata,
  "path" | "mtime" | "size" | "hash" | "txId"
> & { previousHash: string };

// A file matching the record may have caught up after a divergence. Its
// previous render inputs are no longer reliable. Keep any newer snapshot.
export const acceptSyncedFormatting = async (
  db: DatabaseCli,
  files: SyncedFormatting[],
): ResultAsync<void> => {
  if (!files.length) return ok(undefined);
  return tryCatch(
    db.transaction(
      async (tx) => {
        const table = cliSnapshotMetadataTable;
        for (const { path, previousHash, txId, ...values } of files) {
          tx.update(table)
            .set({ ...values, inputHash: null })
            .where(
              and(
                eq(table.path, path),
                eq(table.hash, previousHash),
                eq(table.txId, txId),
              ),
            )
            .run();
        }
      },
      { behavior: "immediate" },
    ),
  );
};

export const isRenderInputUnchanged = async (
  db: DatabaseCli,
  fs: FileSystem,
  paths: ConfigPaths,
  filePath: string,
  inputHash: string,
): Promise<boolean> => {
  const absolutePath = resolveSnapshotPath(filePath, paths);
  const row = findSnapshotRow(db, getRelativeSnapshotPath(absolutePath, paths));
  if (row?.inputHash !== inputHash) return false;
  return fs.exists(absolutePath);
};

const updateInputHash = (
  db: DatabaseCli,
  snapshotPath: string,
  inputHash: string,
): Result<void> =>
  tryCatch(() => {
    db.update(cliSnapshotMetadataTable)
      .set({ inputHash })
      .where(eq(cliSnapshotMetadataTable.path, snapshotPath))
      .run();
  });

export const saveSnapshot = async (
  db: DatabaseCli,
  fs: FileSystem,
  paths: ConfigPaths,
  filePath: string,
  content: string,
  version: GraphVersion,
  entityUid: EntityUid | null,
  options: {
    isAccounted: IsAccounted;
    mode?: SnapshotMode;
    inputHash?: string;
    format?: (rendered: string, source: string) => string;
  },
): ResultAsync<SnapshotSaveResult> => {
  const mode = options.mode ?? "fast";
  const inputHash = options.inputHash;
  const absolutePath = resolveSnapshotPath(filePath, paths);
  const snapshotPath = getRelativeSnapshotPath(absolutePath, paths);
  let newHash = calculateContentHash(content);

  const existingMetadata = findSnapshotRow(db, snapshotPath);

  const skipAndRecordInputHash = (): Result<SnapshotSaveResult> => {
    if (inputHash === undefined || existingMetadata?.inputHash === inputHash)
      return ok("skipped");
    const updateResult = updateInputHash(db, snapshotPath, inputHash);
    if (isErr(updateResult)) return updateResult;
    return ok("skipped");
  };

  if (existingMetadata && existingMetadata.hash === newHash) {
    const exists = await fs.exists(absolutePath);
    if (exists) {
      if (mode === "fast") return skipAndRecordInputHash();

      // verify or force: check actual file content
      const fileHash = await calculateSnapshotHash(fs, absolutePath);
      if (fileHash === existingMetadata.hash) return skipAndRecordInputHash();

      if (mode === "verify") return ok("skipped-diverged");

      // mode === "force": fall through to write
    }
  }

  let needsWrite = true;
  if (mode !== "force") {
    const replaceResult = await checkReplacement(
      fs,
      absolutePath,
      {
        path: snapshotPath,
        entityUid,
        snapshot: existingMetadata,
        newHash,
      },
      options.isAccounted,
    );
    if (isErr(replaceResult)) return replaceResult;
    const { safe, content: source } = replaceResult.data;
    if (!safe) return ok("skipped-diverged");
    if (source !== undefined && options.format) {
      content = options.format(content, source);
      newHash = calculateContentHash(content);
      needsWrite = content !== source;
      if (!needsWrite && newHash === existingMetadata?.hash)
        return skipAndRecordInputHash();
    }
  }

  if (needsWrite) {
    const mkdirResult = await fs.mkdir(dirname(absolutePath), {
      recursive: true,
    });
    if (isErr(mkdirResult)) return mkdirResult;

    const writeResult = await fs.writeFile(absolutePath, content);
    if (isErr(writeResult)) return writeResult;
  }

  const statResult = fs.stat(absolutePath);
  if (isErr(statResult)) return statResult;

  const insertResult = upsertSnapshotMetadata(db, {
    path: snapshotPath,
    txId: version.id,
    entityUid,
    mtime: statResult.data.mtime,
    size: statResult.data.size,
    hash: newHash,
    inputHash,
  });
  if (isErr(insertResult)) return insertResult;

  return ok(needsWrite ? "written" : "skipped");
};

export const refreshSnapshotMetadata = (
  db: DatabaseCli,
  fs: FileSystem,
  paths: ConfigPaths,
  absolutePath: string,
  content: string,
  version: GraphVersion,
  entityUid: EntityUid | null,
): Result<void> => {
  const snapshotPath = getRelativeSnapshotPath(absolutePath, paths);
  const hash = calculateContentHash(content);

  const statResult = fs.stat(absolutePath);
  if (isErr(statResult)) return statResult;

  return upsertSnapshotMetadata(db, {
    path: snapshotPath,
    txId: version.id,
    entityUid,
    mtime: statResult.data.mtime,
    size: statResult.data.size,
    hash,
  });
};

export const cleanupOrphanSnapshots = async (
  db: DatabaseCli,
  fs: FileSystem,
  paths: ConfigPaths,
  renderedPaths: string[],
  namespace: NamespaceEditable,
  options: { isAccounted: IsAccounted; mode?: SnapshotMode },
): ResultAsync<string[]> => {
  const allMetadataResult = getSnapshotMetadata(db);
  if (isErr(allMetadataResult)) return allMetadataResult;

  const renderedSet = new Set(renderedPaths);
  const isConfigNamespace = namespace === "config";
  const divergedPaths: string[] = [];

  for (const metadata of allMetadataResult.data) {
    const isConfigPath = metadata.path.startsWith(BINDER_DIR);
    if (isConfigPath !== isConfigNamespace) continue;
    if (renderedSet.has(metadata.path)) continue;

    const absolutePath = resolveSnapshotPath(metadata.path, paths);
    if (options.mode !== "force") {
      const replaceResult = await checkReplacement(
        fs,
        absolutePath,
        {
          path: metadata.path,
          entityUid: metadata.entityUid,
          snapshot: metadata,
        },
        options.isAccounted,
      );
      if (isErr(replaceResult)) return replaceResult;
      if (!replaceResult.data.safe) {
        divergedPaths.push(metadata.path);
        // Keep the metadata: its entityUid lets a later sync update the moved
        // record instead of creating a new one from the old path.
        continue;
      }
    }

    const exists = await fs.exists(absolutePath);
    if (exists) {
      const rmResult = await fs.rm(absolutePath);
      if (isErr(rmResult)) return rmResult;
    }

    const deleteResult = tryCatch(() => {
      db.delete(cliSnapshotMetadataTable)
        .where(eq(cliSnapshotMetadataTable.path, metadata.path))
        .run();
    });
    if (isErr(deleteResult)) return deleteResult;
  }

  return ok(divergedPaths);
};
