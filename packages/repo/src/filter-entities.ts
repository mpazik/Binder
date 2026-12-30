import { fail, includes, isErr, ok, type ResultAsync } from "@binder/utils";
import { and, asc, desc, or, sql, type SQL } from "drizzle-orm";
import {
  type configTable,
  type recordTable,
  tableStoredFields,
} from "./schema";
import type { DbTransaction } from "./db.ts";
import { resolveEntityRefs } from "./entity-store.ts";
import { canHoldStoredAttributes } from "./model/attributed-value.ts";
import { RangeFilterSchema } from "./model/query.ts";
import {
  getSearchableFields,
  isComplexFilter,
  isComplexNormalized,
  normalizeFilter,
  rangeMatchesField,
} from "./model/match-filters.ts";
import type {
  EntityRef,
  EntitySchema,
  FieldDef,
  Filter,
  Filters,
  NamespaceEditable,
  OrderBy,
} from "./model";

export {
  getSearchableFields,
  isComplexFilter,
  matchesFilter,
  matchesFilters,
} from "./model/match-filters.ts";

type EntityTable = typeof recordTable | typeof configTable;

const getValuePathSql = (
  table: EntityTable,
  fieldKey: string,
  fieldDef: FieldDef | undefined,
): SQL => {
  const path = `$.${fieldKey}`;
  const isStoredAsIs =
    !fieldDef || fieldDef.allowMultiple || !canHoldStoredAttributes(fieldDef);
  return isStoredAsIs
    ? sql`${path}`
    : sql`CASE json_type(${table.fields}, ${`${path}[1]`}) WHEN 'object' THEN ${`${path}[0]`} ELSE ${path} END`;
};

export const getFieldSql = (
  table: EntityTable,
  fieldKey: string,
  fieldDef: FieldDef | undefined,
): SQL => {
  if (includes(tableStoredFields, fieldKey)) {
    const column = table[fieldKey as keyof EntityTable];
    return sql`${column}`;
  }
  return sql`json_extract(${table.fields}, ${getValuePathSql(table, fieldKey, fieldDef)})`;
};

const itemSql = sql`CASE json_each.type WHEN 'array' THEN json_extract(json_each.value, '$[0]') ELSE json_each.value END`;

const someItem = (listSql: SQL, condition: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM json_each(${listSql}) WHERE ${condition})`;

const buildFilterCondition = (
  table: EntityTable,
  fieldKey: string,
  filter: Filter,
  schema: EntitySchema,
): SQL | undefined => {
  const fieldDef = schema.fields[fieldKey];
  const fieldSql = getFieldSql(table, fieldKey, fieldDef);
  const normalized = normalizeFilter(filter);
  const isMultiValue = fieldDef?.allowMultiple === true;
  const matchValue = (toCondition: (valueSql: SQL) => SQL): SQL =>
    isMultiValue
      ? someItem(fieldSql, toCondition(itemSql))
      : toCondition(fieldSql);

  if (!isComplexNormalized(normalized))
    return matchValue((it) => sql`${it} = ${normalized}`);

  const { op, value } = normalized;

  switch (op) {
    case "range": {
      if (
        !isComplexFilter(filter) ||
        filter.op !== "range" ||
        !rangeMatchesField(filter, fieldDef)
      )
        return sql`0`;
      const [lower, upper] = value;
      // json_extract exposes JSON booleans as integers. Check the JSON type,
      // not just SQLite's storage class, to avoid treating true as numeric 1.
      const typeSql = includes(tableStoredFields, fieldKey)
        ? sql`typeof(${fieldSql})`
        : sql`json_type(${table.fields}, ${getValuePathSql(table, fieldKey, fieldDef)})`;
      const typeCondition =
        typeof lower.value === "number"
          ? sql`${typeSql} IN ('integer', 'real')`
          : sql`${typeSql} = 'text'`;
      return and(
        typeCondition,
        lower.inclusive
          ? sql`${fieldSql} >= ${lower.value}`
          : sql`${fieldSql} > ${lower.value}`,
        upper.inclusive
          ? sql`${fieldSql} <= ${upper.value}`
          : sql`${fieldSql} < ${upper.value}`,
      );
    }
    case "eq":
      return matchValue((it) => sql`${it} = ${value}`);

    case "not":
      return isMultiValue
        ? sql`NOT ${someItem(fieldSql, sql`${itemSql} = ${value}`)}`
        : sql`${fieldSql} != ${value}`;

    case "in":
    case "notIn": {
      if (!Array.isArray(value) || value.length === 0) return undefined;
      const values = sql.join(
        value.map((v) => sql`${v}`),
        sql`, `,
      );
      if (op === "in") return matchValue((it) => sql`${it} IN (${values})`);
      return isMultiValue
        ? sql`NOT ${someItem(fieldSql, sql`${itemSql} IN (${values})`)}`
        : sql`${fieldSql} NOT IN (${values})`;
    }

    case "match":
    case "contains":
      if (typeof value !== "string") return undefined;
      return matchValue((it) => sql`${it} LIKE ${"%" + value + "%"}`);

    case "notContains": {
      if (typeof value !== "string") return undefined;
      const pattern = "%" + value + "%";
      return isMultiValue
        ? sql`(${fieldSql} IS NOT NULL AND NOT ${someItem(fieldSql, sql`${itemSql} LIKE ${pattern}`)})`
        : sql`${fieldSql} NOT LIKE ${pattern}`;
    }

    case "lt":
      return matchValue((it) => sql`${it} < ${value}`);

    case "lte":
      return matchValue((it) => sql`${it} <= ${value}`);

    case "gt":
      return matchValue((it) => sql`${it} > ${value}`);

    case "gte":
      return matchValue((it) => sql`${it} >= ${value}`);

    case "empty":
      if (isMultiValue) {
        // Multi-value fields serialize to JSON arrays; '[]' is empty.
        return value === true
          ? sql`(${fieldSql} IS NULL OR ${fieldSql} = '' OR ${fieldSql} = '[]')`
          : sql`(${fieldSql} IS NOT NULL AND ${fieldSql} != '' AND ${fieldSql} != '[]')`;
      }
      return value === true
        ? sql`(${fieldSql} IS NULL OR ${fieldSql} = '')`
        : sql`(${fieldSql} IS NOT NULL AND ${fieldSql} != '')`;

    default:
      return undefined;
  }
};

const buildTextSearchCondition = (
  table: EntityTable,
  text: string,
  schema: EntitySchema,
): SQL | undefined => {
  const searchableFields = getSearchableFields(schema);

  if (searchableFields.length === 0) return undefined;

  const pattern = `%${text}%`;
  const likeClauses = searchableFields.map((field) => {
    const fieldSql = getFieldSql(table, field.key, field);
    return field.allowMultiple
      ? someItem(fieldSql, sql`${itemSql} LIKE ${pattern}`)
      : sql`${fieldSql} LIKE ${pattern}`;
  });

  if (likeClauses.length === 1) return likeClauses[0];
  return or(...likeClauses);
};

const relationFilterOps = new Set(["eq", "not", "in", "notIn"]);

const isRefLike = (value: unknown): value is EntityRef =>
  typeof value === "string" || typeof value === "number";

const refMapKey = (ref: EntityRef): string => `${typeof ref}:${String(ref)}`;

const collectRelationFilterRefs = (filter: Filter): EntityRef[] => {
  if (isRefLike(filter)) return [filter];
  if (Array.isArray(filter)) return filter.filter(isRefLike);
  if (typeof filter !== "object" || filter === null) return [];
  if (!relationFilterOps.has(filter.op)) return [];

  if (filter.op === "in" || filter.op === "notIn") {
    if (!Array.isArray(filter.value)) return [];
    return filter.value.filter(isRefLike);
  }

  return isRefLike(filter.value) ? [filter.value] : [];
};

const normalizeRelationFilter = (
  filter: Filter,
  resolvedRefMap: Map<string, string>,
): Filter => {
  const resolveRef = (ref: EntityRef): string =>
    resolvedRefMap.get(refMapKey(ref)) ?? String(ref);

  const resolveFilterValue = (value: string | number): string | number =>
    isRefLike(value) ? resolveRef(value) : value;

  if (isRefLike(filter)) return resolveRef(filter);

  if (Array.isArray(filter))
    return filter.map(resolveFilterValue) as (string | number)[];

  if (typeof filter !== "object" || filter === null) return filter;
  if (filter.op === "range" || !relationFilterOps.has(filter.op)) return filter;

  if (
    (filter.op === "in" || filter.op === "notIn") &&
    Array.isArray(filter.value)
  ) {
    return {
      ...filter,
      value: filter.value.map(resolveFilterValue) as (string | number)[],
    };
  }

  if (isRefLike(filter.value)) {
    return { ...filter, value: resolveRef(filter.value) };
  }

  return filter;
};

export const normalizeFilters = async (
  tx: DbTransaction,
  namespace: NamespaceEditable,
  filters: Filters,
  schema: EntitySchema,
): ResultAsync<Filters> => {
  for (const [fieldKey, filter] of Object.entries(filters)) {
    if (!isComplexFilter(filter) || filter.op !== "range") continue;
    if (
      !RangeFilterSchema.safeParse(filter).success ||
      !rangeMatchesField(filter, schema.fields[fieldKey])
    ) {
      return fail(
        "invalid-filter-value",
        `Filter field '${fieldKey}': range requires two matching numeric, date, datetime, or period endpoints and a scalar field of that datatype and period format`,
      );
    }
  }
  if (namespace !== "record") return ok(filters);

  const refsWithField: { ref: EntityRef; fieldKey: string }[] = [];
  for (const [fieldKey, filter] of Object.entries(filters)) {
    if (fieldKey === "$text") continue;
    if (schema.fields[fieldKey]?.dataType !== "relation") continue;
    for (const ref of collectRelationFilterRefs(filter as Filter)) {
      refsWithField.push({ ref, fieldKey });
    }
  }

  if (refsWithField.length === 0) return ok(filters);

  const refsToResolve = refsWithField.map((r) => r.ref);
  const resolvedResult = await resolveEntityRefs(tx, "record", refsToResolve);
  if (isErr(resolvedResult)) {
    const inner = resolvedResult.error;
    const failing = refsWithField.find(({ ref }) => {
      const refStr = String(ref);
      return inner.message?.includes(refStr);
    });
    const fieldHint = failing
      ? `Filter field '${failing.fieldKey}': record '${failing.ref}' not found`
      : inner.message;
    return fail("invalid-filter-value", fieldHint, inner.data);
  }

  const resolvedRefMap = new Map<string, string>();
  for (let i = 0; i < refsToResolve.length; i++) {
    const originalRef = refsToResolve[i]!;
    const resolvedRef = resolvedResult.data[i]!;
    resolvedRefMap.set(refMapKey(originalRef), resolvedRef);
  }

  const normalizedFilters: Filters = {};
  for (const [fieldKey, filter] of Object.entries(filters)) {
    if (fieldKey === "$text") {
      normalizedFilters[fieldKey] = filter;
      continue;
    }

    if (schema.fields[fieldKey]?.dataType !== "relation") {
      normalizedFilters[fieldKey] = filter;
      continue;
    }

    normalizedFilters[fieldKey] = normalizeRelationFilter(
      filter as Filter,
      resolvedRefMap,
    );
  }

  return ok(normalizedFilters);
};

export const buildWhereClause = (
  table: EntityTable,
  filters: Filters,
  schema: EntitySchema,
): SQL | undefined => {
  const conditions: SQL[] = [];

  for (const [fieldKey, filter] of Object.entries(filters)) {
    if (fieldKey === "$text") {
      if (typeof filter === "string") {
        const textCondition = buildTextSearchCondition(table, filter, schema);
        if (textCondition) conditions.push(textCondition);
      }
      continue;
    }
    const condition = buildFilterCondition(table, fieldKey, filter, schema);
    if (condition) conditions.push(condition);
  }

  if (conditions.length === 0) return undefined;
  if (conditions.length === 1) return conditions[0];

  return and(...conditions);
};

export const buildOrderByClause = (
  table: EntityTable,
  orderBy: OrderBy,
  schema: EntitySchema,
): SQL[] =>
  orderBy.map((field) => {
    const descending = field.startsWith("!");
    const fieldKey = descending ? field.slice(1) : field;
    const fieldDef = schema.fields[fieldKey];
    const fieldSql = getFieldSql(table, fieldKey, fieldDef);
    const sortSql = fieldDef?.allowMultiple
      ? sql`CASE WHEN ${fieldSql} IS NULL THEN NULL ELSE (SELECT json_group_array(${itemSql}) FROM json_each(${fieldSql})) END`
      : fieldSql;
    return descending ? desc(sortSql) : asc(sortSql);
  });
