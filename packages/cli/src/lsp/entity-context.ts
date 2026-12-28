import type {
  EntitySchema,
  EntityType,
  Fieldset,
  FieldsetNested,
  Filters,
  KnowledgeGraph,
  QueryParams,
} from "@binder/repo";
import {
  isErr,
  isObjectEmpty,
  ok,
  resultFallback,
  type ResultAsync,
} from "@binder/utils";
import { extractFieldValues } from "../utils/interpolate-fields.ts";
import { getTypeFromFilters, interpolateQueryParams } from "../utils/query.ts";
import { getPathPattern, type NavigationItem } from "../document/navigation.ts";
import type { DatabaseCli } from "../db";
import { getSnapshotEntityUid } from "../lib/snapshot.ts";
import { createVersionedCache } from "../lib/versioned-cache.ts";
import type { RuntimeContextWithDb } from "../runtime.ts";

export type DocumentEntityContext =
  | { kind: "single"; entities: FieldsetNested[] }
  | { kind: "list"; entities: FieldsetNested[]; queryType?: EntityType }
  | { kind: "document"; entities: FieldsetNested[] };

const searchEntities = async (
  kg: KnowledgeGraph,
  query: QueryParams,
): ResultAsync<FieldsetNested[]> => {
  const searchResult = await kg.search(query);
  if (isErr(searchResult)) return ok([]);
  return ok(searchResult.data.items);
};

/** Extracts a `uid` value from document content (e.g. YAML frontmatter). */
export const extractUidFromContent = (content: string): string | undefined => {
  const match = content.match(/^uid:\s*(\S+)/m);
  return match?.[1];
};

/**
 * Resolves which entities a document maps to:
 * 1. Snapshot uid lookup → 2. Path field extraction → 3. Content uid fallback.
 * List-style nav items (with `query`) execute the query directly.
 */
export const fetchEntityContext = async (
  kg: KnowledgeGraph,
  db: DatabaseCli,
  schema: EntitySchema,
  navItem: NavigationItem,
  relativePath: string,
  content?: string,
): ResultAsync<DocumentEntityContext> => {
  const snapshotUid = getSnapshotEntityUid(db, relativePath);
  const pathFields: Fieldset = snapshotUid
    ? { uid: snapshotUid }
    : resultFallback(
        extractFieldValues(getPathPattern(navItem), relativePath),
        {},
      );

  if (navItem.query) {
    const query = resultFallback(
      interpolateQueryParams(schema, navItem.query, [pathFields]),
      navItem.query,
    );

    const queryType = query.filters
      ? getTypeFromFilters(query.filters)
      : undefined;

    const entities = await searchEntities(kg, query);
    if (isErr(entities)) return entities;
    return ok({
      kind: "list",
      entities: entities.data,
      queryType,
    });
  }

  // Empty filters match every record, so a path without fields finds nothing.
  let entities = isObjectEmpty(pathFields)
    ? ok([])
    : await searchEntities(kg, {
        filters: pathFields as unknown as Filters,
      });
  if (isErr(entities)) return entities;

  // Content uid fallback: when snapshot and path extraction didn't identify
  // an entity, try reading the uid from the document content as a last resort.
  if (entities.data.length === 0 && !snapshotUid && content) {
    const contentUid = extractUidFromContent(content);
    if (contentUid) {
      const fallback = await searchEntities(kg, {
        filters: { uid: contentUid } as unknown as Filters,
      });
      if (!isErr(fallback) && fallback.data.length > 0) {
        entities = fallback;
      }
    }
  }

  const kind = navItem.includes ? "single" : "document";
  return ok({ kind, entities: entities.data });
};

export type EntityContextCache = {
  get: (
    schema: EntitySchema,
    relativePath: string,
    navigationItem: NavigationItem,
    content?: string,
  ) => ResultAsync<DocumentEntityContext>;
  invalidateAll: () => void;
};

export type EntityContextCacheCtx = Pick<RuntimeContextWithDb, "kg" | "db">;

export const createEntityContextCache = (
  ctx: EntityContextCacheCtx,
): EntityContextCache => {
  const { kg, db } = ctx;
  const cache = createVersionedCache<DocumentEntityContext>(kg);

  return {
    get: (schema, relativePath, navigationItem, content) =>
      cache.get(relativePath, () =>
        fetchEntityContext(
          kg,
          db,
          schema,
          navigationItem,
          relativePath,
          content,
        ),
      ),
    invalidateAll: cache.clear,
  };
};
