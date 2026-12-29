import {
  type ComponentType,
  type ReactElement,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  type FieldDef,
  type Fieldset,
  type FieldValue,
  getDisplayName,
  getRelationRef,
  isRelationTuple,
} from "@binder/repo/model";
import {
  getItems,
  type RecordItemProps,
  type RecordLinkOptions,
  type RecordSearch,
  type RelationLayout,
} from "./editor.ts";
import {
  toMatch,
  useLinkedRecords,
  useRelatedRecords,
} from "./linked-record.ts";

const PAGE_SIZE = 20;

const DefaultItem = ({
  label,
  href,
  linkAttributes,
}: Omit<RecordItemProps, "record">): ReactElement => {
  const values = Object.entries(linkAttributes);
  return (
    <>
      {href ? (
        <a data-slot="binder-value-link" href={href}>
          {label}
        </a>
      ) : (
        label
      )}
      {values.length > 0 && (
        <span data-slot="binder-value-attributes">
          {` (${values.map(([key, it]) => `${key}: ${String(it)}`).join(", ")})`}
        </span>
      )}
    </>
  );
};

type ItemOptions = Pick<RecordLinkOptions, "getRecordHref" | "recordItems"> & {
  item?: ComponentType<RecordItemProps>;
};

type LinkedRecordItemProps = ItemOptions & {
  link: FieldValue;
  record: Fieldset | undefined;
};

export const LinkedRecordItem = ({
  link,
  record,
  item,
  recordItems,
  getRecordHref,
}: LinkedRecordItemProps): ReactElement => {
  const ref = getRelationRef(link);
  if (!ref) return <span data-slot="binder-value">{JSON.stringify(link)}</span>;
  const props = {
    label: record ? toMatch(record).label : ref,
    href: getRecordHref?.(ref),
    linkAttributes: isRelationTuple(link) ? link[1] : {},
  };
  const Item = item ?? recordItems?.[String(record?.type)];
  return (
    <span data-slot="binder-value">
      {record && Item ? (
        <Item {...props} record={record} />
      ) : (
        <DefaultItem {...props} />
      )}
    </span>
  );
};

type RecordListProps = ItemOptions & {
  name: string;
  layout: RelationLayout;
  items: { link: FieldValue; record: Fieldset | undefined }[];
  onShowMore?: () => void;
};

const RecordList = ({
  name,
  layout,
  items,
  onShowMore,
  ...options
}: RecordListProps): ReactElement => {
  const list = useRef<HTMLUListElement>(null);
  const focusIndex = useRef<number | null>(null);
  // The focused button can disappear with the last page.
  useLayoutEffect(() => {
    if (focusIndex.current === null || !items[focusIndex.current]) return;
    (list.current?.children[focusIndex.current] as HTMLElement).focus();
    focusIndex.current = null;
  });
  return (
    <ul ref={list} data-slot="binder-value-list">
      {items.map(({ link, record }, index) => (
        <li
          key={index}
          tabIndex={-1}
          data-slot={layout === "block" ? "binder-value-item" : "binder-tag"}
        >
          <LinkedRecordItem link={link} record={record} {...options} />
        </li>
      ))}
      {onShowMore && (
        <li>
          <button
            type="button"
            data-slot="binder-show-more"
            aria-label={`Show more: ${name}`}
            onClick={() => {
              focusIndex.current = items.length;
              onShowMore();
            }}
          >
            Show more
          </button>
        </li>
      )}
    </ul>
  );
};

type ListOptions = ItemOptions & { field: FieldDef; layout: RelationLayout };

const LinkedRecordList = ({
  field,
  links,
  search,
  ...options
}: ListOptions & {
  links: readonly FieldValue[];
  search?: RecordSearch;
}): ReactElement => {
  const [limit, setLimit] = useState(PAGE_SIZE);
  const shown = links.slice(0, limit);
  const records = useLinkedRecords(
    shown.flatMap((link) => getRelationRef(link) ?? []),
    search,
  );
  const items = shown.map((link) => ({
    link,
    record: records.get(getRelationRef(link) ?? ""),
  }));
  if (!field.allowMultiple)
    return <LinkedRecordItem {...items[0]!} {...options} />;
  return (
    <RecordList
      {...options}
      name={getDisplayName(field)}
      items={items}
      onShowMore={
        links.length > limit ? () => setLimit(limit + PAGE_SIZE) : undefined
      }
    />
  );
};

const RelatedRecordList = ({
  field,
  relatedTo,
  search,
  ...options
}: ListOptions & {
  relatedTo: string;
  search: RecordSearch;
}): ReactElement => {
  const [limit, setLimit] = useState(PAGE_SIZE);
  const related = useRelatedRecords(field.inverseOf!, relatedTo, limit, search);
  if (related.status === "loading")
    return <span data-slot="binder-value-empty">Loading…</span>;
  if (related.status === "failed")
    return (
      <span data-slot="binder-value-failed">
        Could not load: {related.message}
      </span>
    );
  if (related.records.length === 0)
    return <span data-slot="binder-value-empty">None</span>;
  return (
    <RecordList
      {...options}
      name={getDisplayName(field)}
      items={related.records.map((record) => ({
        link: toMatch(record).ref,
        record,
      }))}
      onShowMore={
        related.hasMore ? () => setLimit(limit + PAGE_SIZE) : undefined
      }
    />
  );
};

export type RelationDisplayProps = RecordLinkOptions & {
  field: FieldDef;
  value?: FieldValue;
  /**
   * The UID of a stored record. Binder stores some lists on the linked records,
   * such as the tasks of a project. This finds them with `search` and ignores
   * `value`.
   */
  relatedTo?: string;
  layout?: RelationLayout;
  item?: ComponentType<RecordItemProps>;
};

export const RelationDisplay = ({
  value,
  relatedTo,
  search,
  relationLayouts,
  ...props
}: RelationDisplayProps): ReactElement => {
  const { field } = props;
  const isRelated = relatedTo && search && field.inverseOf;
  const layout =
    props.layout ??
    relationLayouts?.[field.key] ??
    (isRelated ? "block" : "inline");
  if (isRelated)
    return (
      <RelatedRecordList
        key={`${field.key} ${relatedTo}`}
        {...props}
        layout={layout}
        relatedTo={relatedTo}
        search={search}
      />
    );
  if (value === null || value === undefined || getItems(value).length === 0)
    return <span data-slot="binder-value-empty">Not set</span>;
  return (
    <LinkedRecordList
      {...props}
      layout={layout}
      links={field.allowMultiple ? getItems(value) : [value]}
      search={search}
    />
  );
};
