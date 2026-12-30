import type { ReactElement } from "react";
import {
  type EntityType,
  type FieldKey,
  type Fieldset,
  getDisplayName,
  type RecordSchema,
} from "@binder/repo/model";
import { getItems, type RecordLinkOptions } from "./editor.ts";
import { FieldDisplay, type FieldDisplayProps } from "./field-display.tsx";
import { getDraftFields, pickFieldsInKeyOrder } from "./record-draft.ts";

export type FieldsetDisplayProps = RecordLinkOptions & {
  displays?: FieldDisplayProps["displays"];
  schema: RecordSchema;
  values: Fieldset;
  fields?: readonly FieldKey[];
  showEmpty?: boolean;
};

export const FieldsetDisplay = ({
  schema,
  values,
  fields: pickedKeys,
  showEmpty = false,
  ...links
}: FieldsetDisplayProps): ReactElement => {
  const allFields = getDraftFields(schema, {
    kind: "delete",
    type: values.type as EntityType,
    base: values,
  });
  const fields = pickedKeys
    ? pickFieldsInKeyOrder(allFields, pickedKeys)
    : allFields;
  return (
    <dl data-slot="binder-fieldset-display">
      {fields
        .filter(({ value, relatedTo }) =>
          relatedTo ? links.search : showEmpty || getItems(value).length > 0,
        )
        .map(({ field, value, relatedTo }) => (
          <div
            key={field.key}
            data-slot="binder-display-field"
            data-type={field.dataType}
          >
            <dt data-slot="binder-field-label">{getDisplayName(field)}</dt>
            <dd>
              <FieldDisplay
                field={field}
                value={value}
                relatedTo={relatedTo}
                {...links}
              />
            </dd>
          </div>
        ))}
    </dl>
  );
};
