import type { ReactElement } from "react";
import {
  type FieldDef,
  type FieldValue,
  getRelationRef,
  isRelationTuple,
} from "@binder/repo/model";
import { getItems, type RecordSearch } from "./editor.ts";
import { useLinkedRecord } from "./linked-record.ts";
import { isTagField } from "./tag-editor.tsx";
import { isCalendarDate, isCalendarTimestamp } from "./text-editor.tsx";

export type RecordLinkOptions = {
  search?: RecordSearch;
  getRecordHref?: (uidOrKey: string) => string;
};

export type FieldDisplayProps = RecordLinkOptions & {
  field: FieldDef;
  value: FieldValue | undefined;
};

const formatText = (field: FieldDef, value: FieldValue): string => {
  if (field.dataType === "boolean" && typeof value === "boolean")
    return value ? "Yes" : "No";
  if (typeof value === "object") return JSON.stringify(value, null, 2);
  const option = field.options?.find(({ key }) => key === value);
  return option?.name ?? String(value);
};

const formatTime = (
  { dataType }: FieldDef,
  value: FieldValue,
): string | undefined => {
  if (typeof value !== "string") return undefined;
  if (dataType === "date" && isCalendarDate(value))
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeZone: "UTC",
    }).format(new Date(value));
  return dataType === "datetime" && isCalendarTimestamp(value)
    ? new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(value))
    : undefined;
};

const LinkedRecord = ({
  value,
  search,
  getRecordHref,
}: FieldDisplayProps & { value: FieldValue }): ReactElement => {
  const ref = getRelationRef(value);
  const { match } = useLinkedRecord(ref, search);
  if (!ref) return <span data-slot="value">{JSON.stringify(value)}</span>;
  const label = match?.label ?? ref;
  const attributes = isRelationTuple(value) ? Object.entries(value[1]) : [];
  return (
    <span data-slot="value">
      {getRecordHref ? <a href={getRecordHref(ref)}>{label}</a> : label}
      {attributes.length > 0 && (
        <span data-slot="value-attributes">
          {` (${attributes.map(([key, it]) => `${key}: ${String(it)}`).join(", ")})`}
        </span>
      )}
    </span>
  );
};

const SingleValue = (
  props: FieldDisplayProps & { value: FieldValue },
): ReactElement => {
  const { field, value } = props;
  if (field.dataType === "relation") return <LinkedRecord {...props} />;
  const time = formatTime(field, value);
  if (time !== undefined)
    return (
      <time data-slot="value" dateTime={String(value)}>
        {time}
      </time>
    );
  const text = formatText(field, value);
  const isWebAddress = field.dataType === "uri" && /^https?:\/\//i.test(text);
  return (
    <span data-slot="value">
      {isWebAddress ? (
        <a href={text} rel="noreferrer">
          {text}
        </a>
      ) : (
        text
      )}
    </span>
  );
};

export const FieldDisplay = (props: FieldDisplayProps): ReactElement => {
  const { field, value } = props;
  const items = getItems(value);
  if (value === null || value === undefined || items.length === 0)
    return <span data-slot="value-empty">Not set</span>;
  if (!field.allowMultiple) return <SingleValue {...props} value={value} />;
  const isTagList = isTagField(field) || field.dataType === "option";
  return (
    <ul data-slot="value-list">
      {items.map((item, index) => (
        <li key={index} data-slot={isTagList ? "tag" : "value-item"}>
          <SingleValue {...props} value={item} />
        </li>
      ))}
    </ul>
  );
};
