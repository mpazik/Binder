import type { EntitySchema, FieldDef } from "./schema.ts";
import type { Fieldset, FieldValue } from "./field.ts";
import { periodFormats } from "./period-format.ts";
import type { ComplexFilter, Filter, Filters, RangeFilter } from "./query.ts";

export const isComplexFilter = (filter: Filter): filter is ComplexFilter =>
  typeof filter === "object" &&
  filter !== null &&
  "op" in filter &&
  "value" in filter;

type RangeEndpoint = {
  value: number | string;
  inclusive: boolean;
};
type NormalizedRangeFilter = {
  op: "range";
  value: [RangeEndpoint, RangeEndpoint];
};
type NormalizedComplexFilter =
  Exclude<ComplexFilter, RangeFilter> | NormalizedRangeFilter;
type NormalizedFilter = NormalizedComplexFilter | string | number | boolean;

const normalizeEndpoint = (
  endpoint: RangeFilter["value"][number],
): RangeEndpoint =>
  typeof endpoint === "object"
    ? endpoint
    : { value: endpoint, inclusive: true };

export const normalizeFilter = (filter: Filter): NormalizedFilter => {
  if (Array.isArray(filter)) return { op: "in", value: filter };
  if (isComplexFilter(filter) && filter.op === "range") {
    return {
      op: "range",
      value: [
        normalizeEndpoint(filter.value[0]),
        normalizeEndpoint(filter.value[1]),
      ],
    };
  }
  return filter;
};

export const isComplexNormalized = (
  filter: NormalizedFilter,
): filter is NormalizedComplexFilter =>
  typeof filter === "object" && filter !== null;

export const rangeMatchesField = (
  filter: RangeFilter,
  field: FieldDef | undefined,
): boolean => {
  if (!field || field.allowMultiple) return false;
  const lower = normalizeEndpoint(filter.value[0]).value;
  if (field.dataType === "period") {
    const format = periodFormats[field.periodFormat ?? "day"];
    return filter.value.every((endpoint) => {
      const value = normalizeEndpoint(endpoint).value;
      return typeof value === "string" && !format.validate(value, {});
    });
  }
  if (typeof lower === "number")
    return (
      field.dataType === "integer" ||
      field.dataType === "decimal" ||
      field.dataType === "seqId"
    );
  return field.dataType === "date"
    ? lower.length === 10
    : field.dataType === "datetime" && lower.length === 24;
};

const matchesNormalizedFilter = (
  filter: NormalizedFilter,
  value: FieldValue,
): boolean => {
  if (!isComplexNormalized(filter)) {
    return value === filter;
  }

  const { op, value: filterValue } = filter;

  switch (op) {
    case "range": {
      const [lower, upper] = filterValue;
      if (
        (typeof value !== "number" && typeof value !== "string") ||
        typeof value !== typeof lower.value
      )
        return false;
      return (
        (lower.inclusive ? value >= lower.value : value > lower.value) &&
        (upper.inclusive ? value <= upper.value : value < upper.value)
      );
    }
    case "eq":
      return value === filterValue;
    case "not":
      return value !== filterValue;
    case "in":
      return (
        Array.isArray(filterValue) &&
        (typeof value === "string" || typeof value === "number") &&
        filterValue.includes(value)
      );
    case "notIn":
      return (
        Array.isArray(filterValue) &&
        (typeof value === "string" || typeof value === "number") &&
        !filterValue.includes(value)
      );
    case "match":
    case "contains":
      return (
        typeof value === "string" &&
        typeof filterValue === "string" &&
        value.includes(filterValue)
      );
    case "notContains":
      return (
        typeof value === "string" &&
        typeof filterValue === "string" &&
        !value.includes(filterValue)
      );
    case "lt":
      return (
        (typeof value === "number" || typeof value === "string") &&
        value < (filterValue as number | string)
      );
    case "lte":
      return (
        (typeof value === "number" || typeof value === "string") &&
        value <= (filterValue as number | string)
      );
    case "gt":
      return (
        (typeof value === "number" || typeof value === "string") &&
        value > (filterValue as number | string)
      );
    case "gte":
      return (
        (typeof value === "number" || typeof value === "string") &&
        value >= (filterValue as number | string)
      );
    case "empty": {
      const isEmpty =
        value == null ||
        value === "" ||
        (Array.isArray(value) && value.length === 0);
      return filterValue === true ? isEmpty : !isEmpty;
    }
    default:
      return false;
  }
};

export const matchesFilter = (filter: Filter, value: FieldValue): boolean =>
  matchesNormalizedFilter(normalizeFilter(filter), value);

const textSearchDataTypes = new Set(["plaintext", "richtext"]);
const textSearchExcludedFields = new Set(["id", "uid", "type", "tags"]);

export const getSearchableFields = (schema: EntitySchema): FieldDef[] =>
  Object.values(schema.fields).filter(
    (f) =>
      textSearchDataTypes.has(f.dataType) &&
      !textSearchExcludedFields.has(f.key),
  );

const matchesTextSearch = (
  text: string,
  entity: Fieldset,
  schema: EntitySchema,
): boolean => {
  const lowerText = text.toLowerCase();
  const fields = getSearchableFields(schema);
  for (const field of fields) {
    const value = entity[field.key];
    if (typeof value === "string" && value.toLowerCase().includes(lowerText)) {
      return true;
    }
    if (field.allowMultiple && Array.isArray(value)) {
      for (const item of value) {
        if (
          typeof item === "string" &&
          item.toLowerCase().includes(lowerText)
        ) {
          return true;
        }
      }
    }
  }
  return false;
};

export const matchesFilters = (
  filters: Filters,
  entity: Fieldset,
  schema?: EntitySchema,
): boolean => {
  for (const [fieldKey, filter] of Object.entries(filters)) {
    if (fieldKey === "$text") {
      if (
        typeof filter === "string" &&
        schema &&
        !matchesTextSearch(filter, entity, schema)
      )
        return false;
      continue;
    }
    if (
      schema &&
      isComplexFilter(filter) &&
      filter.op === "range" &&
      !rangeMatchesField(filter, schema.fields[fieldKey])
    )
      return false;
    if (!matchesFilter(filter, entity[fieldKey])) return false;
  }
  return true;
};
