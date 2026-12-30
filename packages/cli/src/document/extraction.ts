import {
  type EntitySchema,
  type FieldsetNested,
  type FieldValue,
  type Includes,
  isFieldsetNested,
  type QueryParams,
} from "@binder/repo";
import { createError, err, isErr, ok, type Result } from "@binder/utils";
import { findView, type NavigationItem } from "./navigation.ts";
import { parseMarkdown } from "./markdown.ts";
import { extractFields, parseViewOutput } from "./view.ts";
import { parseYamlEntity, parseYamlList } from "./yaml.ts";
import { getDocumentFileType } from "./document.ts";
import {
  getPreambleFieldKeys,
  type ViewKey,
  type Views,
} from "./view-entity.ts";
import { extractFrontmatterFromAst } from "./frontmatter.ts";
import { createFieldAccumulator } from "./field-accumulator.ts";

export type ExtractedProjection = {
  items: FieldsetNested[];
  query: QueryParams;
};

export type ExtractedFileData =
  | { kind: "single"; entity: FieldsetNested }
  | { kind: "list"; entities: FieldsetNested[]; query: QueryParams }
  | {
      kind: "document";
      entity: FieldsetNested;
      projections: ExtractedProjection[];
      includes: Includes | undefined;
    };

const dedupeByUid = (entities: FieldsetNested[]): FieldsetNested[] => {
  const seenUids = new Set<string>();
  return entities.map((node) => {
    const uid = node.uid;
    if (typeof uid !== "string") return node;
    if (seenUids.has(uid)) {
      const { uid: _, ...rest } = node;
      return rest;
    }
    seenUids.add(uid);
    return node;
  });
};

const isQueryParams = (value: unknown): value is QueryParams =>
  typeof value === "object" && value !== null && "filters" in value;

const extractProjections = (entity: FieldsetNested): ExtractedProjection[] => {
  const projections: ExtractedProjection[] = [];

  const traverse = (node: FieldsetNested) => {
    if (node.type === "Dataview" && isQueryParams(node.query)) {
      const data = node.data;
      if (Array.isArray(data)) {
        const items = data.filter(isFieldsetNested);
        projections.push({ items, query: node.query });
      }
    }

    const blockContent = node.blockContent;
    if (Array.isArray(blockContent)) {
      for (const child of blockContent) {
        if (isFieldsetNested(child)) {
          traverse(child);
        }
      }
    }
  };

  traverse(entity);
  return projections;
};

const extractFromYamlSingle = (content: string): Result<ExtractedFileData> => {
  const parseResult = parseYamlEntity(content);
  if (isErr(parseResult)) return parseResult;

  return ok({ kind: "single", entity: parseResult.data });
};

const extractFromYamlList = (
  navItem: NavigationItem,
  content: string,
): Result<ExtractedFileData> => {
  const parseResult = parseYamlList(content);
  if (isErr(parseResult)) return parseResult;

  if (!navItem.query) {
    return err(
      createError(
        "missing_query",
        "Navigation item with YAML list must have query",
      ),
    );
  }

  return ok({
    kind: "list",
    entities: parseResult.data,
    query: navItem.query,
  });
};

const extractFromMarkdown = (
  schema: EntitySchema,
  navItem: NavigationItem,
  markdown: string,
  views: Views,
  base: FieldsetNested,
): Result<ExtractedFileData> => {
  const viewEntity = findView(views, navItem.view);

  const hasPreamble =
    viewEntity.preamble !== undefined && viewEntity.preamble.length > 0;
  const fmResult = hasPreamble
    ? extractFrontmatterFromAst(parseMarkdown(markdown))
    : ok({
        frontmatterFields: {},
        bodyAst: parseViewOutput(viewEntity.viewAst, markdown),
      });
  if (isErr(fmResult)) return fmResult;

  const { frontmatterFields, bodyAst } = fmResult.data;

  const fileFieldsResult = extractFields(
    schema,
    views,
    viewEntity.key as ViewKey,
    bodyAst,
    base,
  );
  if (isErr(fileFieldsResult)) return fileFieldsResult;

  const accumulator = createFieldAccumulator(base);
  const preambleKeys = new Set(getPreambleFieldKeys(viewEntity.preamble));

  for (const [key, value] of Object.entries(fileFieldsResult.data)) {
    // Preamble relation fields appear in the body as projected/included data
    // (e.g. {parent.title}), not as editable values. The frontmatter holds
    // the authoritative relation ref. Skip these to avoid false conflicts.
    if (preambleKeys.has(key) && isFieldsetNested(value as FieldValue)) {
      continue;
    }
    accumulator.set([key], value as FieldValue, { origin: "body" });
  }
  for (const [key, value] of Object.entries(frontmatterFields)) {
    accumulator.set([key], value as FieldValue, { origin: "frontmatter" });
  }

  const mergeResult = accumulator.result();
  if (isErr(mergeResult)) return mergeResult;

  const entity = mergeResult.data;
  const projections = extractProjections(entity);

  return ok({
    kind: "document",
    entity,
    projections,
    includes: viewEntity.viewIncludes,
  });
};

export const extractRaw = (
  schema: EntitySchema,
  navItem: NavigationItem,
  content: string,
  filePath: string,
  views: Views,
  base: FieldsetNested,
): Result<ExtractedFileData> => {
  const fileType = getDocumentFileType(filePath);

  if (fileType === "yaml") {
    if (navItem.includes) {
      return extractFromYamlSingle(content);
    }
    if (navItem.query) {
      return extractFromYamlList(navItem, content);
    }
    return err(
      createError(
        "invalid_yaml_config",
        "YAML navigation item must have includes or query",
      ),
    );
  }

  if (fileType === "markdown") {
    return extractFromMarkdown(schema, navItem, content, views, base);
  }

  return err(
    createError("unsupported_file_type", "Unsupported file type", {
      data: { path: filePath },
    }),
  );
};

const extractEmptyFileAsBaseRecord = (
  navItem: NavigationItem,
  filePath: string,
  views: Views,
  base: FieldsetNested,
): ExtractedFileData | undefined => {
  const fileType = getDocumentFileType(filePath);
  if (fileType === "yaml" && navItem.includes)
    return { kind: "single", entity: base };
  if (fileType === "markdown")
    return {
      kind: "document",
      entity: base,
      projections: [],
      includes: findView(views, navItem.view).viewIncludes,
    };
  return undefined;
};

/**
 * Converts file content into record data. A file changes the knowledge graph
 * only through a successful result; callers must not create records from a
 * failed extraction. See the "Guarantees" section of the `bidirectional-sync`
 * feature doc.
 */
export const extract = (
  schema: EntitySchema,
  navItem: NavigationItem,
  content: string,
  filePath: string,
  views: Views,
  base: FieldsetNested,
): Result<ExtractedFileData> => {
  if (content.trim() === "") {
    const empty = extractEmptyFileAsBaseRecord(navItem, filePath, views, base);
    if (empty) return ok(empty);
  }

  const rawResult = extractRaw(schema, navItem, content, filePath, views, base);
  if (isErr(rawResult)) return rawResult;

  const data = rawResult.data;

  if (data.kind === "single") {
    return ok(data);
  }

  if (data.kind === "list") {
    return ok({
      ...data,
      entities: dedupeByUid(data.entities),
    });
  }

  return ok({
    ...data,
    projections: data.projections.map((p) => ({
      ...p,
      items: dedupeByUid(p.items),
    })),
  });
};
