import { useEffect, useRef, useState } from "react";
import { groupBy, isErr } from "@binder/utils";
import {
  type EntityRef,
  type FieldKey,
  type Fieldset,
  resolveEntityRefType,
} from "@binder/repo/model";
import type { RecordSearch } from "./editor.ts";

export type RelationMatch = { ref: string; label: string; type?: string };

export const toMatch = (record: Fieldset): RelationMatch => ({
  ref: String(record.uid ?? record.key),
  label: String(record.title ?? record.name ?? record.key ?? record.uid),
  type: typeof record.type === "string" ? record.type : undefined,
});

// Hosts may pass a new function on every render. Only a changed reference
// starts a search.
const useLatest = <T>(value: T) => {
  const latest = useRef(value);
  useEffect(() => {
    latest.current = value;
  });
  return latest;
};

export const useLinkedRecords = (
  refs: readonly string[],
  search: RecordSearch | undefined,
): ReadonlyMap<string, Fieldset> => {
  const [records, setRecords] = useState<ReadonlyMap<string, Fieldset>>(
    new Map(),
  );
  const requested = useRef(new Set<string>());
  const latestSearch = useLatest(search);

  const refsKey = JSON.stringify(refs);
  useEffect(() => {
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
          if (isErr(result)) return;
          const found = result.data.items.map(
            (record) => [String(record[refType]), record] as const,
          );
          setRecords((current) => new Map([...current, ...found]));
        });
  }, [refsKey, latestSearch]);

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
