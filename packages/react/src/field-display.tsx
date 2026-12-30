import type { ComponentType, ReactElement } from "react";
import {
  type FieldDef,
  type FieldValue,
  getAttributes,
  isAttributedValue,
  stripAttributes,
} from "@binder/repo/model";
import { getItems, type RecordLinkOptions } from "./editor.ts";
import { RelationDisplay } from "./relation-display.tsx";
import { isTagField } from "./tag-editor.tsx";
import { isCalendarDate, isCalendarTimestamp } from "./text-editor.tsx";
import { ValueAttributes } from "./value-attributes.tsx";

export type FieldDisplayProps = RecordLinkOptions & {
  field: FieldDef;
  value: FieldValue | undefined;
  relatedTo?: string;
  displays?: Partial<
    Record<string, ComponentType<Omit<FieldDisplayProps, "displays">>>
  >;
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

const SingleValue = ({
  field,
  value,
}: {
  field: FieldDef;
  value: FieldValue;
}): ReactElement => {
  if (isAttributedValue(value))
    return (
      <>
        <SingleValue field={field} value={stripAttributes(value)} />
        <ValueAttributes attributes={getAttributes(value)} />
      </>
    );
  const time = formatTime(field, value);
  if (time !== undefined)
    return (
      <time data-slot="binder-value" dateTime={String(value)}>
        {time}
      </time>
    );
  const text = formatText(field, value);
  const isWebAddress = field.dataType === "uri" && /^https?:\/\//i.test(text);
  return (
    <span data-slot="binder-value">
      {isWebAddress ? (
        <a data-slot="binder-value-link" href={text} rel="noreferrer">
          {text}
        </a>
      ) : (
        text
      )}
    </span>
  );
};

export const FieldDisplay = ({
  displays,
  ...props
}: FieldDisplayProps): ReactElement => {
  const { field, value, relatedTo } = props;
  const items = getItems(value);
  const Display = displays?.[field.dataType];
  if (Display && (relatedTo || items.length > 0)) return <Display {...props} />;
  if (field.dataType === "relation") return <RelationDisplay {...props} />;
  if (value === null || value === undefined || items.length === 0)
    return <span data-slot="binder-value-empty">Not set</span>;
  if (!field.allowMultiple) return <SingleValue field={field} value={value} />;
  const isTagList = isTagField(field) || field.dataType === "option";
  return (
    <ul data-slot="binder-value-list">
      {items.map((item, index) => (
        <li
          key={index}
          data-slot={isTagList ? "binder-tag" : "binder-value-item"}
        >
          <SingleValue field={field} value={item} />
        </li>
      ))}
    </ul>
  );
};
