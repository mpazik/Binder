import { type ReactElement, useState } from "react";
import { Autocomplete } from "@base-ui/react/autocomplete";
import {
  type FieldDef,
  type FieldKey,
  getDisplayName,
  type RecordSchema,
} from "@binder/repo/model";
import { ResultList } from "./result-list.tsx";

export type AddFieldProps = {
  schema: RecordSchema;
  fields: FieldDef[];
  onAdd: (key: FieldKey) => void;
};

export const AddField = ({
  schema,
  fields,
  onAdd,
}: AddFieldProps): ReactElement => {
  const [query, setQuery] = useState("");
  const text = query.trim().toLowerCase();
  const matches = fields.filter((field) =>
    getDisplayName(field).toLowerCase().includes(text),
  );
  const isNameShared = (field: FieldDef) =>
    Object.values(schema.fields).filter(
      (other) => getDisplayName(other) === getDisplayName(field),
    ).length > 1;
  return (
    <Autocomplete.Root
      items={matches}
      filter={null}
      itemToStringValue={getDisplayName}
      autoHighlight
      openOnInputClick
      value={query}
      onValueChange={(next, { reason }) => {
        if (reason === "input-change") setQuery(next);
      }}
      onOpenChange={(isOpen) => {
        if (!isOpen) setQuery("");
      }}
    >
      <Autocomplete.Input
        data-slot="binder-add-field"
        aria-label="Add field"
        placeholder="Add field…"
      />
      <ResultList
        name="Fields"
        getKey={(field: FieldDef) => field.key}
        getLabel={getDisplayName}
        getHint={(field) => (isNameShared(field) ? field.key : undefined)}
        onPick={(field) => onAdd(field.key)}
        status={matches.length === 0 && "No fields"}
      />
    </Autocomplete.Root>
  );
};
