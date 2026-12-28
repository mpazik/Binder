import { fail, ok } from "@binder/utils";
import {
  type EntityId,
  type EntityKey,
  type FieldDef,
  type Fieldset,
  matchesFilters,
} from "@binder/repo/model";
import type { RecordSearch } from "../src/index.ts";

export const createField = (
  name: string,
  dataType: string,
  options: Partial<FieldDef> = {},
): FieldDef => ({
  id: 1 as EntityId,
  key: name.toLowerCase().replaceAll(" ", "-") as EntityKey,
  name,
  dataType,
  ...options,
});

export const mockRecords: Fieldset[] = [
  { uid: "0aaaaaaaaaa", key: "anna", type: "Person", title: "Anna Nowak" },
  { uid: "0bbbbbbbbbb", key: "ben", type: "Person", title: "Ben Clarke" },
  { uid: "0cccccccccc", key: "launch", type: "Project", title: "Launch site" },
];

export const createSearch =
  (records: Fieldset[]): RecordSearch =>
  async ({ filters = {}, pagination }) => {
    const { $text, ...others } = filters;
    const text = typeof $text === "string" ? $text.toLowerCase() : "";
    const items = records.filter(
      (record) =>
        matchesFilters(others, record) &&
        String(record.title).toLowerCase().includes(text),
    );
    return ok({ items: items.slice(0, pagination?.limit) });
  };

export const mockSearch = createSearch(mockRecords);

export const mockFailedSearch: RecordSearch = async () =>
  fail("connection-failed", "The server does not respond");
