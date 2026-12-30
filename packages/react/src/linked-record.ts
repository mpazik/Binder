import { createContext, useContext, useEffect, useRef, useState } from "react";
import { groupBy, isErr } from "@binder/utils";
import {
  type EntityRef,
  type FieldKey,
  type Fieldset,
  resolveEntityRefType,
} from "@binder/repo/model";
import type { RecordSearch } from "./editor.ts";
import { useLatest } from "./use-latest.ts";

export type RelationMatch = { ref: string; label: string; type?: string };

export const toMatch = (record: Fieldset): RelationMatch => ({
  ref: String(record.uid ?? record.key),
  label: String(record.title ?? record.name ?? record.key ?? record.uid),
  type: typeof record.type === "string" ? record.type : undefined,
});

export type WorkspaceVersion = string | number | undefined;

/** Linked records are read again when it changes. */
export const WorkspaceVersionContext =
  createContext<WorkspaceVersion>(undefined);

export const useLinkedRecords = (
  refs: readonly string[],
  search: RecordSearch | undefined,
): ReadonlyMap<string, Fieldset> => {
  const [records, setRecords] = useState<ReadonlyMap<string, Fieldset>>(
    new Map(),
  );
  const requested = useRef(new Set<string>());
  const latestSearch = useLatest(search);
  const version = useContext(WorkspaceVersionContext);
  const requestedVersion = useRef(version);

  const refsKey = JSON.stringify(refs);
  useEffect(() => {
    if (requestedVersion.current !== version) {
      requestedVersion.current = version;
      requested.current.clear();
    }
    const missing = (JSON.parse(refsKey) as string[]).filter(
      (ref) => !requested.current.has(ref),
    );
    if (!latestSearch.current) return;
    for (const ref of missing) requested.current.add(ref);
    const byRefType = groupBy(missing, (ref) =>
      resolveEntityRefType(ref as EntityRef),
    );
    for (const [refType, value] of Object.entries(byRefType))
      void latestSearch
        .current({
          filters: { [refType]: { op: "in", value } },
          pagination: { limit: value.length },
        })
        .then((result) => {
          if (isErr(result) || requestedVersion.current !== version) return;
          const found = result.data.items.map(
            (record) => [String(record[refType]), record] as const,
          );
          setRecords((current) => {
            const others = [...current].filter(([ref]) => !value.includes(ref));
            return new Map([...others, ...found]);
          });
        });
  }, [refsKey, latestSearch, version]);

  return records;
};

export type RelatedRecords =
  | { status: "loading" }
  | { status: "failed"; message: string }
  | { status: "ready"; records: Fieldset[]; hasMore: boolean };

export const useRelatedRecords = (
  linkingFieldKey: FieldKey,
  linkedUid: string,
  limit: number,
  search: RecordSearch,
): RelatedRecords => {
  const [related, setRelated] = useState<RelatedRecords>({ status: "loading" });
  const latestSearch = useLatest(search);
  useEffect(() => {
    let isCurrent = true;
    void latestSearch
      .current({
        filters: { [linkingFieldKey]: linkedUid },
        pagination: { limit: limit + 1 },
      })
      .then((result) => {
        if (!isCurrent) return;
        if (isErr(result))
          return setRelated({
            status: "failed",
            message: result.error.message ?? result.error.key,
          });
        const { items } = result.data;
        setRelated({
          status: "ready",
          records: items.slice(0, limit),
          hasMore: items.length > limit,
        });
      });
    return () => {
      isCurrent = false;
    };
  }, [linkingFieldKey, linkedUid, limit, latestSearch]);
  return related;
};

export type LinkedRecord = {
  match: RelationMatch | null;
  remember: (match: RelationMatch) => void;
};

export const useLinkedRecord = (
  ref: string | undefined,
  search: RecordSearch | undefined,
): LinkedRecord => {
  const [picked, remember] = useState<RelationMatch | null>(null);
  const isPicked = picked !== null && picked.ref === ref;
  const records = useLinkedRecords(ref && !isPicked ? [ref] : [], search);
  const record = ref ? records.get(ref) : undefined;
  return {
    match: isPicked ? picked : record ? toMatch(record) : null,
    remember,
  };
};
