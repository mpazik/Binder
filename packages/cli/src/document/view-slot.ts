import { type FieldDef } from "@binder/repo";
import { assertDefinedPass } from "@binder/utils";
import type { FieldSlot, SlotPosition } from "./field-slot.ts";
import {
  BLOCK_VIEW_KEY,
  DOCUMENT_VIEW_KEY,
  PHRASE_VIEW_KEY,
  SECTION_VIEW_KEY,
} from "./view.const.ts";
import type { ViewEntity, Views } from "./view-entity.ts";

export type ViewFieldSlotProps = {
  view?: string;
  where?: string;
};

export type ViewFieldSlot = FieldSlot<ViewFieldSlotProps>;

export const getSlotPosition = (slot: ViewFieldSlot): SlotPosition =>
  slot.slotPosition ?? "phrase";

export const isRelation = (fieldDef: FieldDef): boolean =>
  fieldDef.dataType === "relation";

export const isMultiValueRelation = (fieldDef: FieldDef): boolean =>
  isRelation(fieldDef) && fieldDef.allowMultiple === true;

const DEFAULT_VIEW_BY_POSITION: Record<SlotPosition, string> = {
  phrase: PHRASE_VIEW_KEY,
  line: PHRASE_VIEW_KEY,
  block: BLOCK_VIEW_KEY,
  section: SECTION_VIEW_KEY,
  part: SECTION_VIEW_KEY,
  document: DOCUMENT_VIEW_KEY,
};

const findRequestedView = (
  slot: ViewFieldSlot,
  views: Views,
): ViewEntity | undefined =>
  views.find((view) => view.key === slot.props?.view);

export const getMissingViewKey = (
  slot: ViewFieldSlot,
  views: Views,
): string | undefined =>
  findRequestedView(slot, views) ? undefined : slot.props?.view;

export const getItemView = (slot: ViewFieldSlot, views: Views): ViewEntity => {
  const requestedView = findRequestedView(slot, views);
  if (requestedView) return requestedView;
  const defaultKey = DEFAULT_VIEW_BY_POSITION[getSlotPosition(slot)];
  return assertDefinedPass(views.find((t) => t.key === defaultKey));
};
