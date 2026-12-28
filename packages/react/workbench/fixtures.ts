import { fail, ok } from "@binder/utils";
import type {
  EntityId,
  EntityKey,
  FieldDef,
  Fieldset,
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

export const mockSearch: RecordSearch = async ({ filters = {} }) => {
  const { $text, type, uid, key } = filters;
  const types =
    typeof type === "object" && "op" in type ? [type.value].flat() : undefined;
  return ok({
    items: mockRecords.filter(
      (record) =>
        (!types || types.some((it) => it === record.type)) &&
        (uid === undefined || record.uid === uid) &&
        (key === undefined || record.key === key) &&
        (typeof $text !== "string" ||
          String(record.title).toLowerCase().includes($text.toLowerCase())),
    ),
  });
};

export const mockFailedSearch: RecordSearch = async () =>
  fail("connection-failed", "The server does not respond");
