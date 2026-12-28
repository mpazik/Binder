import type { ReactElement } from "react";
import type {
  EntityType,
  FieldKey,
  Fieldset,
  RecordSchema,
} from "@binder/repo/model";
import { getItems } from "./editor.ts";
import { FieldDisplay, type RecordLinkOptions } from "./field-display.tsx";
import { getDraftFields, pickFieldsInKeyOrder } from "./record-draft.ts";

export type FieldsetDisplayProps = RecordLinkOptions & {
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
    <dl data-slot="fieldset-display">
      {fields
        .filter(({ value }) => showEmpty || getItems(value).length > 0)
        .map(({ field, value }) => (
          <div
            key={field.key}
            data-slot="display-field"
            data-type={field.dataType}
          >
            <dt data-slot="field-label">{field.name}</dt>
            <dd>
              <FieldDisplay field={field} value={value} {...links} />
            </dd>
          </div>
        ))}
    </dl>
  );
};
