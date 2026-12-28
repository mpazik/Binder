import type { GraphVersion, ReadonlyKnowledgeGraph } from "@binder/repo";
import { isErr, ok, type ResultAsync } from "@binder/utils";

export type VersionedCache<T> = {
  get: (key: string, load: () => ResultAsync<T>) => ResultAsync<T>;
  clear: () => void;
};

/**
 * Caches values derived from the knowledge graph. A value is valid only while
 * the graph version is the one it was loaded at, so commits and rollbacks from
 * any process invalidate it.
 */
export const createVersionedCache = <T>(
  kg: Pick<ReadonlyKnowledgeGraph, "version">,
): VersionedCache<T> => {
  const entries = new Map<string, { hash: GraphVersion["hash"]; value: T }>();

  return {
    get: async (key, load) => {
      // Read the version before loading. A commit during the load then leaves
      // an entry with an old version, which the next call reloads.
      const versionResult = await kg.version();
      if (isErr(versionResult)) return versionResult;
      const { hash } = versionResult.data;

      const entry = entries.get(key);
      if (entry?.hash === hash) return ok(entry.value);

      const result = await load();
      if (isErr(result)) return result;

      entries.set(key, { hash, value: result.data });
      return result;
    },
    clear: () => {
      entries.clear();
    },
  };
};
