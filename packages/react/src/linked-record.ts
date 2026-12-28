import { useEffect, useRef, useState } from "react";
import { isErr } from "@binder/utils";
import {
  type EntityRef,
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

export type LinkedRecord = {
  match: RelationMatch | null;
  remember: (match: RelationMatch) => void;
};

export const useLinkedRecord = (
  ref: string | undefined,
  search: RecordSearch | undefined,
): LinkedRecord => {
  const [resolved, setResolved] = useState<{
    ref: string;
    match: RelationMatch;
  } | null>(null);

  // Hosts may pass a new function on every render. Only a changed reference
  // starts a search.
  const latestSearch = useRef(search);
  useEffect(() => {
    latestSearch.current = search;
  });

  const isResolved = resolved?.ref === ref;
  useEffect(() => {
    if (!ref || isResolved || !latestSearch.current) return;
    let isCurrent = true;
    void latestSearch
      .current({
        filters: { [resolveEntityRefType(ref as EntityRef)]: ref },
        pagination: { limit: 1 },
      })
      .then((result) => {
        if (!isCurrent) return;
        const record = isErr(result) ? undefined : result.data.items[0];
        setResolved({
          ref,
          match: record ? toMatch(record) : { ref, label: ref },
        });
      });
    return () => {
      isCurrent = false;
    };
  }, [ref, isResolved]);

  return {
    match: isResolved ? (resolved?.match ?? null) : null,
    remember: (match) => setResolved({ ref: match.ref, match }),
  };
};
