import { isDeepStrictEqual } from "node:util";
import {
  type EntitySchema,
  type FieldKey,
  type FieldsetNested,
  type FieldValue,
  isFieldsetNested,
} from "@binder/repo";
import { fail, isErr, ok, type Result } from "@binder/utils";
import { Document, isMap } from "yaml";
import { applyInlineFormatting } from "../utils/yaml-format.ts";
import { keepYamlFormatting, parseYamlEntity } from "./yaml.ts";
import { type BlockAST, parseAst, removePosition } from "./markdown.ts";

export const renderFrontmatterString = (
  entity: FieldsetNested,
  preambleKeys: FieldKey[],
  schema?: EntitySchema,
): string | undefined => {
  const data: Record<string, FieldValue> = {};
  let hasValue = false;

  for (const key of preambleKeys) {
    const value = entity[key];
    if (value === null || value === undefined) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    data[key] = value;
    hasValue = true;
  }

  if (!hasValue) return undefined;

  const blockFields = schema
    ? new Set(
        Object.entries(schema.fields)
          .filter(([_, f]) => f.dataType === "relation")
          .map(([k]) => k),
      )
    : undefined;

  const doc = new Document(data);
  const root = doc.contents;
  if (isMap(root)) {
    applyInlineFormatting(root, blockFields);
  }
  return doc.toString({ indent: 2, lineWidth: 0 }).trimEnd();
};

/**
 * Put the preamble before the body. Without preamble values, a body that starts
 * with a rule gets an empty block. Otherwise the body would be read back as
 * frontmatter.
 */
export const prependFrontmatter = (
  markdown: string,
  frontmatter: string | undefined,
): string => {
  if (frontmatter) return `---\n${frontmatter}\n---\n\n${markdown}`;
  return markdown.startsWith("---") ? `---\n---\n\n${markdown}` : markdown;
};

export const keepMarkdownFormatting = (
  rendered: string,
  source: string,
  frontmatter: boolean,
): string => {
  if (source === rendered) return source;
  const previous = parseAst(source, { frontmatter }).children;
  const next = parseAst(rendered, { frontmatter }).children;
  const first = previous[0];
  const header = next[0];
  const sameBody = (start: number) =>
    isDeepStrictEqual(
      removePosition(previous.slice(start)),
      removePosition(next.slice(start)),
    );
  if (first?.type !== "yaml" || header?.type !== "yaml")
    return sameBody(0) ? source : rendered;

  const yaml = keepYamlFormatting(header.value, first.value).replace(/\n$/, "");
  const reuseBody = sameBody(1);
  if (reuseBody && yaml === first.value) return source;
  const body = reuseBody
    ? source.slice(first.position!.end.offset!)
    : rendered.slice(header.position!.end.offset!);
  return yaml ? `---\n${yaml}\n---${body}` : `---\n---${body}`;
};

export const extractFrontmatterFromAst = (
  ast: BlockAST,
): Result<{ frontmatterFields: FieldsetNested; bodyAst: BlockAST }> => {
  const yamlNode = ast.children.find((child) => child.type === "yaml");
  if (!yamlNode || !("value" in yamlNode) || typeof yamlNode.value !== "string")
    return ok({ frontmatterFields: {}, bodyAst: ast });

  const bodyAst = {
    ...ast,
    children: ast.children.filter((child) => child.type !== "yaml"),
  } as BlockAST;
  if (yamlNode.value.trim() === "")
    return ok({ frontmatterFields: {}, bodyAst });

  const parseResult = parseYamlEntity(yamlNode.value);
  if (isErr(parseResult)) return parseResult;
  if (!isFieldsetNested(parseResult.data))
    return fail(
      "invalid-frontmatter",
      "The block between the first two '---' lines has no fields. If it is part of the text, put an empty block of two '---' lines before it.",
    );

  return ok({ frontmatterFields: parseResult.data, bodyAst });
};
