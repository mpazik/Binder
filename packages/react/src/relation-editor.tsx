import {
  type KeyboardEvent,
  type ReactElement,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { isErr } from "@binder/utils";
import {
  type EntityRef,
  type Fieldset,
  getRelationRef,
  resolveEntityRefType,
} from "@binder/repo/model";
import {
  type FieldEditorProps,
  getControlProps,
  type RecordSearch,
} from "./editor.ts";
import { TextEditor } from "./text-editor.tsx";

const RESULT_LIMIT = 20;
const SEARCH_DELAY_MS = 150;

export type RelationMatch = { ref: string; label: string; type?: string };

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

const toMatch = (record: Fieldset): RelationMatch => ({
  ref: String(record.uid ?? record.key),
  label: String(record.title ?? record.name ?? record.key ?? record.uid),
  type: typeof record.type === "string" ? record.type : undefined,
});

export const useRelationEditor = (
  props: FieldEditorProps & { search: RecordSearch },
): RelationEditorState => {
  const { field, attrs, value, onChange } = props;
  const [query, setQuery] = useState<string | null>(null);
  const [results, setResults] = useState<RelationResults>({
    status: "loading",
  });
  const [resolved, setResolved] = useState<{
    ref: string;
    match: RelationMatch;
  } | null>(null);

  // Hosts may pass a new function on every render. Only a changed query or
  // reference starts a search.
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
  const isResolved = resolved?.ref === ref;
  useEffect(() => {
    if (!ref || isResolved) return;
    let isCurrent = true;
    void search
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
    selected: ref
      ? { label: ref, ...(isResolved && resolved?.match), ref }
      : null,
    select: (match) => {
      setQuery(null);
      if (!match) return onChange(null);
      const linkedRefs = [ref, isResolved ? resolved?.match.ref : undefined];
      const isAlreadyLinked = linkedRefs.includes(match.ref);
      if (isAlreadyLinked) return;
      setResolved({ ref: match.ref, match });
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
  const [activeIndex, setActiveIndex] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const optionId = (index: number) => `${listId}-${index}`;

  const isOpen = query !== null;
  const matches = results.status === "ready" ? results.matches : [];
  const active = isOpen ? matches[activeIndex] : undefined;

  // Typing over the selected label starts a new search.
  const label = selected?.label;
  useLayoutEffect(() => {
    if (!isOpen && document.activeElement === input.current)
      input.current?.select();
  }, [isOpen, label]);

  const search = (text: string | null) => {
    setQuery(text);
    // Enter picks the best match of a typed search. Before that, it must not
    // replace the linked record.
    setActiveIndex(text ? 0 : -1);
  };

  const moveActive = (index: number) => {
    if (!matches[index]) return;
    setActiveIndex(index);
    document
      .getElementById(optionId(index))
      ?.scrollIntoView({ block: "nearest" });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!isOpen) {
      if (event.key !== "ArrowDown") return;
      event.preventDefault();
      return search("");
    }
    if (event.key === "ArrowDown") moveActive(activeIndex + 1);
    else if (event.key === "ArrowUp") moveActive(activeIndex - 1);
    else if (event.key === "Enter") {
      if (active) select(active);
    } else if (event.key === "Escape") search(null);
    else return;
    // An open list owns these keys. Without this, Enter would submit the form
    // and Escape would close a surrounding dialog.
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div data-slot="relation">
      <input
        {...getControlProps(props)}
        ref={input}
        data-slot="relation-input"
        role="combobox"
        autoComplete="off"
        aria-autocomplete="list"
        aria-expanded={isOpen}
        aria-controls={isOpen ? listId : undefined}
        aria-activedescendant={active ? optionId(activeIndex) : undefined}
        placeholder={selected?.label ?? "Search records"}
        value={query ?? selected?.label ?? ""}
        readOnly={props.readOnly}
        onFocus={(event) => event.target.select()}
        {...(!props.readOnly && {
          onClick: () => {
            if (!isOpen) search("");
          },
          onChange: (event) => search(event.target.value),
          onKeyDown,
          onBlur: () => search(null),
        })}
      />
      {selected && !props.readOnly && (
        <button
          type="button"
          data-slot="relation-clear"
          aria-label={`Clear ${props["aria-label"] ?? props.field.name}`}
          onClick={() => {
            select(null);
            input.current?.focus();
          }}
        >
          Clear
        </button>
      )}
      {isOpen && (
        <div
          data-slot="relation-results"
          // Keeps the focus in the input, so blur does not close the list
          // before a click selects or scrolls.
          onMouseDown={(event) => event.preventDefault()}
        >
          <ul role="listbox" id={listId} aria-label={props.field.name}>
            {matches.map((match, index) => (
              <li
                key={match.ref}
                id={optionId(index)}
                role="option"
                data-slot="relation-option"
                aria-selected={index === activeIndex}
                onClick={() => select(match)}
              >
                <span data-slot="relation-option-label">{match.label}</span>
                {match.type && (
                  <span data-slot="relation-option-type">{match.type}</span>
                )}
              </li>
            ))}
          </ul>
          <div role="status" data-slot="relation-status">
            {results.status === "loading" && "Searching…"}
            {results.status === "failed" && `Search failed: ${results.message}`}
            {results.status === "ready" && matches.length === 0 && "No records"}
          </div>
        </div>
      )}
    </div>
  );
};

export const RelationEditor = (props: FieldEditorProps): ReactElement => {
  if (props.search) return <RelationSearch {...props} search={props.search} />;
  const ref = props.value == null ? undefined : getRelationRef(props.value);
  return <TextEditor {...props} value={ref ?? props.value} />;
};
