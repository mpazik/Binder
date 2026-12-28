import {
  type ReactElement,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Autocomplete } from "@base-ui/react/autocomplete";
import { isErr } from "@binder/utils";
import { getRelationRef } from "@binder/repo/model";
import {
  type FieldEditorProps,
  getControlProps,
  type RecordSearch,
} from "./editor.ts";
import { OpenIcon, RemoveIcon } from "./icons.tsx";
import {
  type RelationMatch,
  toMatch,
  useLinkedRecord,
} from "./linked-record.ts";
import { TextEditor } from "./text-editor.tsx";

const RESULT_LIMIT = 20;
const SEARCH_DELAY_MS = 150;

export type RelationResults =
  | { status: "loading" }
  | { status: "failed"; message: string }
  | { status: "ready"; matches: RelationMatch[] };

export type RelationEditorState = {
  selected: RelationMatch | null;
  select: (match: RelationMatch | null) => void;
  query: string | null;
  setQuery: (query: string | null) => void;
  results: RelationResults;
};

export const useRelationEditor = (
  props: FieldEditorProps & { search: RecordSearch },
): RelationEditorState => {
  const { field, attrs, value, onChange } = props;
  const [query, setQuery] = useState<string | null>(null);
  const [results, setResults] = useState<RelationResults>({
    status: "loading",
  });

  // Hosts may pass a new function on every render. Only a changed query starts
  // a search.
  const search = useRef(props.search);
  useEffect(() => {
    search.current = props.search;
  });

  const types = attrs?.only?.length ? attrs.only : field.range;
  const range = types?.join(",") ?? "";
  useEffect(() => {
    if (query === null) return;
    let isCurrent = true;
    setResults({ status: "loading" });
    const text = query.trim();
    const timer = setTimeout(async () => {
      const result = await search.current({
        filters: {
          ...(range && { type: { op: "in", value: range.split(",") } }),
          ...(text && { $text: text }),
        },
        pagination: { limit: RESULT_LIMIT },
      });
      if (!isCurrent) return;
      setResults(
        isErr(result)
          ? {
              status: "failed",
              message: result.error.message ?? result.error.key,
            }
          : { status: "ready", matches: result.data.items.map(toMatch) },
      );
    }, SEARCH_DELAY_MS);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [query, range]);

  // A malformed value is shown as written, so that the user can clear it.
  const ref =
    value == null
      ? undefined
      : (getRelationRef(value) ?? JSON.stringify(value));
  const linked = useLinkedRecord(ref, props.search);

  return {
    selected: ref ? { label: ref, ...linked.match, ref } : null,
    select: (match) => {
      setQuery(null);
      if (!match) return onChange(null);
      const isAlreadyLinked = [ref, linked.match?.ref].includes(match.ref);
      if (isAlreadyLinked) return;
      linked.remember(match);
      onChange(match.ref);
    },
    query,
    setQuery,
    results,
  };
};

const RelationSearch = (
  props: FieldEditorProps & { search: RecordSearch },
): ReactElement => {
  const { selected, select, query, setQuery, results } =
    useRelationEditor(props);
  const input = useRef<HTMLInputElement>(null);
  const isOpen = query !== null;
  const matches = results.status === "ready" ? results.matches : [];

  // Typing over the selected label starts a new search.
  const label = selected?.label;
  useLayoutEffect(() => {
    if (!isOpen && document.activeElement === input.current)
      input.current?.select();
  }, [isOpen, label]);

  return (
    <Autocomplete.Root
      items={matches}
      // The data source has already filtered the records.
      filter={null}
      itemToStringValue={(match: RelationMatch) => match.label}
      // Enter picks the best match of a typed search. Before that, it must not
      // replace the linked record.
      autoHighlight
      openOnInputClick
      open={isOpen}
      onOpenChange={(open, { reason }) => {
        if (!open) setQuery(null);
        else if (!isOpen && reason !== "input-change") setQuery("");
      }}
      value={query ?? selected?.label ?? ""}
      onValueChange={(text, { reason }) => {
        if (reason === "input-change") setQuery(text);
      }}
    >
      <div data-slot="binder-relation">
        <Autocomplete.Input
          {...getControlProps(props)}
          ref={input}
          data-slot="binder-relation-input"
          placeholder={selected?.label ?? props.placeholder ?? "Not set"}
          onFocus={(event) => event.target.select()}
        />
        {selected && (
          <button
            type="button"
            data-slot="binder-relation-clear"
            aria-label={`Clear ${props["aria-label"] ?? props.field.name}`}
            onClick={() => {
              select(null);
              input.current?.focus();
            }}
          >
            <RemoveIcon />
          </button>
        )}
        {selected && props.getRecordHref && (
          <a
            data-slot="binder-relation-open"
            href={props.getRecordHref(selected.ref)}
            aria-label={`Open ${selected.label}`}
          >
            <OpenIcon />
          </a>
        )}
      </div>
      <Autocomplete.Portal>
        <Autocomplete.Positioner
          data-slot="binder-popup-position"
          align="start"
          sideOffset={4}
        >
          <Autocomplete.Popup data-slot="binder-relation-results">
            <Autocomplete.List aria-label={props.field.name}>
              {(match: RelationMatch) => (
                <Autocomplete.Item
                  key={match.ref}
                  value={match}
                  data-slot="binder-relation-option"
                  onClick={() => select(match)}
                >
                  <span data-slot="binder-relation-option-label">
                    {match.label}
                  </span>
                  {match.type && (
                    <span data-slot="binder-relation-option-type">
                      {match.type}
                    </span>
                  )}
                </Autocomplete.Item>
              )}
            </Autocomplete.List>
            <Autocomplete.Status data-slot="binder-relation-status">
              {results.status === "loading" && "Searching…"}
              {results.status === "failed" &&
                `Search failed: ${results.message}`}
              {results.status === "ready" &&
                matches.length === 0 &&
                "No records"}
            </Autocomplete.Status>
          </Autocomplete.Popup>
        </Autocomplete.Positioner>
      </Autocomplete.Portal>
    </Autocomplete.Root>
  );
};

export const RelationEditor = (props: FieldEditorProps): ReactElement => {
  if (props.search) return <RelationSearch {...props} search={props.search} />;
  const ref = props.value == null ? undefined : getRelationRef(props.value);
  return <TextEditor {...props} value={ref ?? props.value} />;
};
