import type { ReactElement } from "react";
import type { Fieldset, FieldValue } from "@binder/repo/model";

const formatAttribute = (value: FieldValue): string =>
  typeof value === "object" ? JSON.stringify(value) : String(value);

export const ValueAttributes = ({
  attributes,
}: {
  attributes: Fieldset;
}): ReactElement | null => {
  const entries = Object.entries(attributes);
  if (entries.length === 0) return null;
  return (
    <span data-slot="binder-value-attributes">
      {` (${entries.map(([key, it]) => `${key}: ${formatAttribute(it)}`).join(", ")})`}
    </span>
  );
};
