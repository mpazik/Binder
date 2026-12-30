import { isDeepStrictEqual } from "node:util";
import {
  Document,
  isMap,
  isNode,
  isPair,
  isScalar,
  isSeq,
  YAMLParseError,
  type YAMLMap,
  type YAMLSeq,
} from "yaml";
import {
  createError,
  type ErrorObject,
  isErr,
  ok,
  type Result,
  tryCatch,
} from "@binder/utils";
import {
  type EntitySchema,
  type FieldsetNested,
  getMultiValueDelimiter,
} from "@binder/repo";
import { parseYaml } from "../utils/parse.ts";
import { applyInlineFormatting } from "../utils/yaml-format.ts";
import { parseYamlDocument } from "./yaml-cst.ts";

const getBlockFields = (schema?: EntitySchema): Set<string> | undefined => {
  if (!schema) return undefined;
  const keys = new Set<string>();
  for (const [key, field] of Object.entries(schema.fields)) {
    if (field.dataType === "relation") {
      keys.add(key);
    } else if (
      field.allowMultiple &&
      getMultiValueDelimiter(field) !== "comma"
    ) {
      keys.add(key);
    }
  }
  return keys.size > 0 ? keys : undefined;
};
const applyEntityFormatting = (
  entity: YAMLMap,
  blockFields?: Set<string>,
): void => {
  for (const pair of entity.items) {
    const value = pair.value;
    const key = isScalar(pair.key) ? String(pair.key.value) : undefined;
    const forceBlock = key !== undefined && blockFields?.has(key);
    if (isMap(value)) {
      applyInlineFormatting(value, blockFields);
    } else if (isSeq(value)) {
      applyInlineFormatting(value, blockFields);
      if (forceBlock) {
        value.flow = false;
      }
    }
  }
};

export const renderYamlEntity = (
  data: FieldsetNested,
  schema?: EntitySchema,
): string => {
  const doc = new Document(data);
  const root = doc.contents;
  if (isMap(root)) {
    applyEntityFormatting(root, getBlockFields(schema));
  }
  return doc.toString({ indent: 2, lineWidth: 0 });
};

// Use the existing mapping for presentation only. Anchors, tags and scalar
// styles can change meaning when edited, so check the result as Binder reads it.
export const keepYamlFormatting = (
  rendered: string,
  source: string,
): string => {
  if (rendered === source) return source;
  const before = parseYamlEntity(source);
  const after = parseYamlEntity(rendered);
  if (isErr(before) || isErr(after)) return rendered;
  if (isDeepStrictEqual(before.data, after.data)) return source;

  const { doc } = parseYamlDocument(source);
  const next = parseYamlDocument(rendered).doc;
  if (!isMap(doc.contents) || !isMap(next.contents)) return rendered;
  const result = tryCatch(() => {
    for (const key of Object.keys(before.data)) {
      if (!Object.hasOwn(after.data, key)) doc.delete(key);
    }
    for (const [key, value] of Object.entries(after.data)) {
      if (isDeepStrictEqual(before.data[key], value)) continue;
      const old = doc.get(key, true);
      const replacement = next.get(key, true);
      if (isNode(old) && isNode(replacement)) {
        replacement.comment = old.comment;
        replacement.commentBefore = old.commentBefore;
        replacement.spaceBefore = old.spaceBefore;
        if (
          isScalar(old) &&
          isScalar(replacement) &&
          typeof value === "string" &&
          (old.type === "QUOTE_SINGLE" || old.type === "QUOTE_DOUBLE")
        )
          replacement.type = old.type;
      }
      doc.set(key, replacement);
    }
    return doc.toString({ lineWidth: 0 });
  });
  if (isErr(result)) return rendered;
  const check = parseYamlEntity(result.data);
  return !isErr(check) && isDeepStrictEqual(check.data, after.data)
    ? result.data
    : rendered;
};

export const renderYamlList = (
  data: FieldsetNested[],
  schema?: EntitySchema,
): string => {
  const doc = new Document({ items: data });
  const blockFields = getBlockFields(schema);

  const itemsSeq = doc.getIn(["items"], true) as YAMLSeq | undefined;
  if (itemsSeq && isSeq(itemsSeq)) {
    itemsSeq.items.forEach((item, index) => {
      if (isMap(item)) {
        applyEntityFormatting(item, blockFields);
        if (index > 0) {
          item.spaceBefore = true;
        }
      }
    });
  }

  return doc.toString({ indent: 2, lineWidth: 0 });
};

const friendlyYamlMessages: Record<string, string | undefined> = {
  MISSING_CHAR_implicit:
    "Found text that isn't a `key: value` pair. " +
    "Add a colon after the field name, or quote the value above if it wraps to the next line.",
  MULTILINE_IMPLICIT_KEY:
    "A value appears to span multiple lines without proper quoting. " +
    "Wrap it in quotes or use a block scalar (|).",
  BLOCK_AS_IMPLICIT_KEY:
    "Unexpected nested value. " +
    "Check for unquoted colons in values or incorrect indentation.",
};

const getFriendlyMessage = (error: YAMLParseError): string => {
  const code = error.code;

  // MISSING_CHAR is used for multiple things (missing quote, missing colon, etc.).
  // Only rewrite the "implicit map keys" variant.
  if (code === "MISSING_CHAR" && /implicit map keys/i.test(error.message)) {
    return friendlyYamlMessages.MISSING_CHAR_implicit!;
  }

  const friendly = code ? friendlyYamlMessages[code] : undefined;
  if (friendly) return friendly;

  // Strip the location suffix that the yaml library appends (we add our own).
  return error.message.replace(/ at line \d+, column \d+:[\s\S]*$/, "");
};

const humanizeYamlError = (error: unknown): ErrorObject => {
  if (error instanceof YAMLParseError) {
    const line = error.linePos?.[0]?.line;
    const location = line ? ` (line ${line})` : "";
    const message = `Could not parse YAML${location}: ${getFriendlyMessage(error)}`;
    return createError("yaml_parse_error", message);
  }
  if (error instanceof Error) {
    return createError(error.name, error.message);
  }
  return createError("unknown", String(error));
};

export const parseYamlEntity = (content: string): Result<FieldsetNested> => {
  const parseResult = parseYaml(content, humanizeYamlError);
  if (isErr(parseResult)) return parseResult;
  return ok(parseResult.data as FieldsetNested);
};

export const parseYamlList = (content: string): Result<FieldsetNested[]> => {
  const parseResult = parseYaml(content, humanizeYamlError);
  if (isErr(parseResult)) return parseResult;
  return ok((parseResult.data as { items: FieldsetNested[] }).items);
};

export const findEntityInYamlList = (
  content: string,
  key: string | undefined,
  uid: string | undefined,
): number => {
  const { doc, lineCounter } = parseYamlDocument(content);
  if (!doc.contents || !isSeq(doc.contents)) return 0;

  for (const item of doc.contents.items) {
    if (!isMap(item)) continue;

    for (const pair of item.items) {
      if (!isPair(pair) || !isScalar(pair.key)) continue;
      if (!isScalar(pair.value)) continue;

      const fieldName = String(pair.key.value);
      const fieldValue = String(pair.value.value);

      const matchesKey = fieldName === "key" && key && fieldValue === key;
      const matchesUid = fieldName === "uid" && uid && fieldValue === uid;

      if (!matchesKey && !matchesUid) continue;

      const range = item.range;
      if (!range) return 0;

      const pos = lineCounter.linePos(range[0]);
      return pos.line - 1;
    }
  }

  return 0;
};
