import {
  type EntitySchema,
  getFieldDefNested,
  type RichtextFormat,
} from "@binder/repo";
import {
  createError,
  err,
  type ErrorObject,
  okVoid,
  type Result,
} from "@binder/utils";
import type { Node } from "unist";
import { EXIT, visit } from "unist-util-visit";
import { isFormatCompatibleWithPosition } from "./field-slot.ts";
import type { ViewEntity, Views } from "./view-entity.ts";
import {
  getItemView,
  getSlotPosition,
  isMultiValueRelation,
  getMissingViewKey,
  isRelation,
  type ViewFieldSlot,
} from "./view-slot.ts";

type CheckedView = Pick<ViewEntity, "viewAst"> & { key?: string };

const isPathThroughSeveralRecords = (
  schema: EntitySchema,
  slot: ViewFieldSlot,
): boolean => {
  const firstFieldDef = schema.fields[slot.path[0]!];
  return (
    slot.path.length > 1 &&
    firstFieldDef !== undefined &&
    isMultiValueRelation(firstFieldDef)
  );
};

const slotRendersRules = (
  schema: EntitySchema,
  views: Views,
  slot: ViewFieldSlot,
  visited: Set<string>,
): boolean => {
  const fieldDef = getFieldDefNested(schema, slot.path);
  if (!fieldDef) return false;
  const isMulti = fieldDef.allowMultiple === true;

  if (isRelation(fieldDef)) {
    const itemView = getItemView(slot, views);
    return (
      (isMulti && itemView.viewFormat === "part") ||
      viewRendersRules(schema, views, itemView, visited)
    );
  }
  if (fieldDef.dataType !== "richtext") return false;
  if (fieldDef.richtextFormat === "document") return true;
  return (
    fieldDef.richtextFormat === "part" &&
    (isMulti || isPathThroughSeveralRecords(schema, slot))
  );
};

const viewRendersRules = (
  schema: EntitySchema,
  views: Views,
  view: ViewEntity,
  visited: Set<string>,
): boolean => {
  if (visited.has(view.key)) return false;
  visited.add(view.key);
  let found = false;
  visit(view.viewAst as Node, (node) => {
    found =
      node.type === "thematicBreak" ||
      (node.type === "fieldSlot" &&
        slotRendersRules(
          schema,
          views,
          node as unknown as ViewFieldSlot,
          visited,
        ));
    return found ? EXIT : undefined;
  });
  return found;
};

const getHint = (format: RichtextFormat, isMulti: boolean): string => {
  if (format === "document" && isMulti)
    return " No Markdown delimiter can separate several documents. Use format 'part', or show the values in the preamble or in a YAML file.";
  if (format === "document")
    return " A document can contain horizontal rules, so no content can follow it. Give it the whole view, or put it after the last rule (---) of the view.";
  if (format === "part" && isMulti)
    return " Horizontal rules (---) separate the parts, so no content can follow them. Give them the whole view, or put them after the last rule (---) of the view.";
  return "";
};

const getFormatProblem = (
  subject: string,
  format: RichtextFormat | undefined,
  slot: ViewFieldSlot,
  isMulti: boolean,
  hint = format ? getHint(format, isMulti) : "",
): string | undefined => {
  if (!format) return undefined;
  const position = getSlotPosition(slot);
  if (
    isFormatCompatibleWithPosition(format, position, isMulti, slot.isLastBlock)
  )
    return undefined;
  return `${subject} with format '${format}' (${isMulti ? "multi" : "single"}-value) is not compatible with slot position '${position}'.${hint}`;
};

const getRuledViewHint = (isMulti: boolean): string =>
  ` The output of this view contains horizontal rules, so it counts as a document. Remove the rules${isMulti ? "" : ", or put the slot after the last rule (---) with no content below it"}.`;

const getSlotProblem = (
  schema: EntitySchema,
  views: Views,
  slot: ViewFieldSlot,
): string | undefined => {
  // Rendering reports unknown fields and paths that are too deep.
  const fieldDef = getFieldDefNested(schema, slot.path);
  if (!fieldDef || slot.path.length > 2) return undefined;

  const subject = `Field '${slot.path.join(".")}'`;
  const isMulti = fieldDef.allowMultiple === true;

  if (isPathThroughSeveralRecords(schema, slot)) {
    const { dataType, richtextFormat } = fieldDef;
    if (dataType !== "richtext" || isMulti) return undefined;
    if (richtextFormat !== "part" && richtextFormat !== "document")
      return undefined;
    return getFormatProblem(subject, richtextFormat, slot, true);
  }

  if (isRelation(fieldDef)) {
    const itemView = getItemView(slot, views);
    const itemSubject = `View '${itemView.key}'`;
    const { viewFormat } = itemView;
    if (
      viewFormat !== "document" &&
      viewRendersRules(schema, views, itemView, new Set())
    )
      return getFormatProblem(
        itemSubject,
        "document",
        slot,
        isMulti,
        getRuledViewHint(isMulti),
      );
    return getFormatProblem(itemSubject, viewFormat, slot, isMulti);
  }

  return getFormatProblem(
    subject,
    fieldDef.dataType === "richtext" ? fieldDef.richtextFormat : undefined,
    slot,
    isMulti,
  );
};

export const findViewErrors = (
  schema: EntitySchema,
  views: Views,
  view: CheckedView,
  visited = new Set<string>(),
): ErrorObject[] => {
  if (view.key !== undefined) {
    if (visited.has(view.key)) return [];
    visited.add(view.key);
  }

  const errors: ErrorObject[] = [];
  visit(view.viewAst, "fieldSlot", (slot: ViewFieldSlot) => {
    const problem = getSlotProblem(schema, views, slot);
    if (problem) {
      const missingView = getMissingViewKey(slot, views);
      const label = `slot '{${slot.value}}'`;
      const location =
        view.key === undefined ? `In ${label}` : `View '${view.key}', ${label}`;
      const note = missingView
        ? `View '${missingView}' does not exist, so a built-in view replaces it. `
        : "";
      errors.push(
        createError(
          "format-position-incompatible",
          `${location}: ${note}${problem}`,
          { data: { view: view.key, slot: slot.value } },
        ),
      );
    }

    const fieldDef = getFieldDefNested(schema, slot.path);
    if (fieldDef && isRelation(fieldDef))
      errors.push(
        ...findViewErrors(schema, views, getItemView(slot, views), visited),
      );
  });
  return errors;
};

export const validateView = (
  schema: EntitySchema,
  views: Views,
  view: CheckedView,
): Result<void> => {
  const [error] = findViewErrors(schema, views, view);
  return error ? err(error) : okVoid;
};
