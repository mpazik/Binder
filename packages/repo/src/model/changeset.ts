import {
  assertEqual,
  assertFailed,
  assertInArrayRange,
  assertInRange,
  assertType,
  assertUndefined,
  fail,
  filterObjectValues,
  isErr,
  isObjectEmpty,
  isEqual,
  isTuple,
  mapObjectValues,
  objEntries,
  ok,
  type Result,
  transformEntries,
} from "@binder/utils";
import type { NamespaceEditable, NamespaceSchema } from "./namespace.ts";
import type { RecordUid } from "./record.ts";
import type { ConfigKey } from "./config.ts";
import {
  type AttributedValue,
  getAttributes,
  hasSameUnderlyingValue,
  isAttributedValue,
  isPlainObject,
  stripAttributes,
  withAttributes,
} from "./attributed-value.ts";
import { type FieldKey, type Fieldset, type FieldValue } from "./field.ts";
import { type EntitySchema } from "./schema.ts";
import {
  applyTextDiff,
  canonicalizeOps,
  composeTextDiffs,
  inverseTextDiff,
  type TextDiffOp,
  transformTextDiffs,
} from "./text-diff.ts";

export type ListMutationInsert = [
  kind: "insert",
  value: FieldValue,
  position?: number,
];
export type ListMutationRemove = [
  kind: "remove",
  value: FieldValue,
  position?: number,
];
/** Has a position only when the list holds several equal underlying values. */
export type ListMutationPatch = [
  kind: "patch",
  value: FieldValue,
  attrChangeset: FieldChangeset,
  position?: number,
];

export type ListMutation =
  ListMutationInsert | ListMutationRemove | ListMutationPatch;

export type ValueChangeSet =
  | [kind: "set", value: FieldValue, previous: FieldValue]
  | [kind: "set", value: FieldValue];
export type ValueChangeClear = [kind: "clear", previous: FieldValue];
export type ValueChangeSeq = [kind: "seq", mutations: ListMutation[]];
export type ValueChangePatch = [kind: "patch", attrChangeset: FieldChangeset];
export type ValueChangeDiff = [kind: "diff", ops: TextDiffOp[]];

export type ValueChange =
  | ValueChangeSet
  | ValueChangeClear
  | ValueChangeSeq
  | ValueChangePatch
  | ValueChangeDiff;

export type FieldChangeset = Record<FieldKey, ValueChange | FieldValue>;
export const emptyChangeset: FieldChangeset = {};
export type EntityChangesetRef<N extends NamespaceEditable> = N extends "record"
  ? RecordUid
  : ConfigKey;
export type EntitiesChangeset<
  N extends NamespaceEditable = "record" | "config",
> = Record<EntityChangesetRef<N>, FieldChangeset>; // assumption is that order or entity change application does not matter
export type RecordsChangeset = EntitiesChangeset<"record">;
export type ConfigChangeset = EntitiesChangeset<"config">;

// Journals hold plain lists unwrapped, so a user's list can start with a change kind.
export const isValueChange = (
  value: ValueChange | FieldValue,
): value is ValueChange => {
  if (!Array.isArray(value)) return false;
  const [kind, payload] = value;
  if (kind === "set") return value.length === 2 || value.length === 3;
  if (kind === "clear") return value.length === 2;
  if (kind === "seq" || kind === "diff")
    return value.length === 2 && Array.isArray(payload);
  return kind === "patch" && isTuple(value);
};

export const isSetChange = (change: ValueChange): change is ValueChangeSet =>
  change[0] === "set";
export const isClearChange = (
  change: ValueChange,
): change is ValueChangeClear => change[0] === "clear";
export const isSeqChange = (change: ValueChange): change is ValueChangeSeq =>
  change[0] === "seq";
export const isPatchChange = (
  change: ValueChange,
): change is ValueChangePatch => change[0] === "patch";
export const isDiffChange = (change: ValueChange): change is ValueChangeDiff =>
  change[0] === "diff";

const getSetPrevious = (change: ValueChangeSet): FieldValue | undefined =>
  change.length === 3 ? change[2] : undefined;

export const normalizeValueChange = (
  change: ValueChange | FieldValue,
): ValueChange => (isValueChange(change) ? change : ["set", change]);

export const compactValueChange = (
  change: ValueChange,
): ValueChange | FieldValue =>
  isSetChange(change) && change.length === 2 && !isValueChange(change[1])
    ? change[1]
    : change;

const createPatchMutation = (
  value: FieldValue,
  attrChangeset: FieldChangeset,
  position: number | null | undefined,
): ListMutationPatch =>
  position == null
    ? ["patch", value, attrChangeset]
    : ["patch", value, attrChangeset, position];

export const inverseMutation = (mutation: ListMutation): ListMutation => {
  if (isInsertMutation(mutation)) {
    const [, value, position] = mutation;
    return ["remove", value, position];
  }
  if (isRemoveMutation(mutation)) {
    const [, value, position] = mutation;
    return ["insert", value, position];
  }
  if (isPatchMutation(mutation)) {
    const [, value, attrChangeset, position] = mutation;
    return createPatchMutation(
      value,
      inverseChangeset(attrChangeset),
      position,
    );
  }
  assertFailed("Unknown mutation kind");
};

export const inverseChange = (change: ValueChange): ValueChange => {
  if (isSetChange(change)) {
    const previous = getSetPrevious(change);
    const value = change[1];
    if (previous === undefined) return ["clear", value];
    return ["set", previous, value];
  }
  if (isClearChange(change)) {
    return ["set", change[1]];
  }
  if (isSeqChange(change)) {
    const invertedMutations = change[1].slice().reverse().map(inverseMutation);
    return ["seq", invertedMutations];
  }
  if (isPatchChange(change)) {
    return ["patch", inverseChangeset(change[1])];
  }
  if (isDiffChange(change)) {
    return ["diff", inverseTextDiff(change[1])];
  }
  assertFailed("Unknown change kind");
};

export const inverseChangeset = (changeset: FieldChangeset): FieldChangeset =>
  mapObjectValues(changeset, (value) =>
    compactValueChange(inverseChange(normalizeValueChange(value))),
  ) as FieldChangeset;

const rebasePositionalMutation = (
  mutation: ListMutationInsert | ListMutationRemove,
  baseMutations: ListMutation[],
): ListMutationInsert | ListMutationRemove => {
  const [kind, value, position] = mutation;
  if (position == null) return mutation;

  let adjustedPosition = position;

  for (const baseMutation of baseMutations) {
    if (isPatchMutation(baseMutation)) continue;

    const [baseKind, , basePos] = baseMutation;
    if (basePos == null) continue;

    if (baseKind === "insert" && basePos <= adjustedPosition) {
      adjustedPosition++;
    } else if (baseKind === "remove" && basePos < adjustedPosition) {
      adjustedPosition--;
    } else if (basePos === adjustedPosition) {
      if (baseKind === "remove" && kind === "remove") {
        assertFailed(
          `Cannot rebase remove operation at position ${adjustedPosition}: both base and change remove from the same position`,
        );
      }
      if (baseKind === kind) {
        assertFailed(
          `Cannot rebase ${kind} operation at position ${adjustedPosition}: conflicting operations at the same position`,
        );
      }
    }
  }

  return [kind, value, adjustedPosition];
};

const rebasePatchMutation = (
  mutation: ListMutationPatch,
  baseMutations: ListMutation[],
): ListMutationPatch => {
  const [, value] = mutation;
  let [, , attrChangeset, position] = mutation;

  for (const baseMutation of baseMutations) {
    if (isPatchMutation(baseMutation)) {
      const isSameTarget =
        isEqual(baseMutation[1], value) &&
        (baseMutation[3] ?? null) === (position ?? null);
      if (isSameTarget)
        attrChangeset = rebaseChangeset(baseMutation[2], attrChangeset);
      continue;
    }
    const [baseKind, , basePosition] = baseMutation;
    if (position == null || basePosition == null) continue;
    if (baseKind === "insert" && basePosition <= position) position++;
    else if (baseKind === "remove" && basePosition < position) position--;
    else if (baseKind === "remove" && basePosition === position)
      assertFailed(
        `Cannot rebase patch operation at position ${position}: the base change removes the value`,
      );
  }
  return createPatchMutation(value, attrChangeset, position);
};

const rebaseChange = (
  baseChange: ValueChange,
  change: ValueChange,
): ValueChange => {
  // Mixed diff × set/clear on the same field is a conflict: the two sides
  // disagree on how to resolve the field, and there is no well-defined merge.
  if (
    (isDiffChange(baseChange) &&
      (isSetChange(change) || isClearChange(change))) ||
    ((isSetChange(baseChange) || isClearChange(baseChange)) &&
      isDiffChange(change))
  ) {
    assertFailed(
      "Cannot rebase: concurrent diff and set/clear changes on the same field",
    );
  }

  if (isSetChange(baseChange) || isClearChange(baseChange)) {
    if (!isSetChange(change) && !isClearChange(change)) {
      return change;
    }

    const baseValue = isSetChange(baseChange) ? baseChange[1] : undefined;
    const basePrevious = isSetChange(baseChange)
      ? getSetPrevious(baseChange)
      : baseChange[1];
    const changePrevious = isSetChange(change)
      ? getSetPrevious(change)
      : change[1];
    const changeValue = isSetChange(change) ? change[1] : undefined;

    if (isEqual(changePrevious, baseValue)) {
      return change;
    }

    if (isEqual(changePrevious, basePrevious)) {
      if (changeValue === undefined) return ["clear", baseValue!];
      return ["set", changeValue, baseValue!];
    }

    assertFailed(
      "Cannot rebase set change. Incoming change is not based on the latest value.",
    );
  }

  if (isSeqChange(baseChange) && isSeqChange(change)) {
    const rebasedMutations = change[1].map((mutation): ListMutation => {
      if (isPatchMutation(mutation)) {
        return rebasePatchMutation(mutation, baseChange[1]);
      }
      return rebasePositionalMutation(mutation, baseChange[1]);
    });

    return ["seq", rebasedMutations];
  }

  if (isPatchChange(baseChange) && isPatchChange(change)) {
    return ["patch", rebaseChangeset(baseChange[1], change[1])];
  }

  if (isDiffChange(baseChange) && isDiffChange(change)) {
    return ["diff", transformTextDiffs(baseChange[1], change[1])];
  }

  return change;
};

export const rebaseChangeset = (
  base: FieldChangeset,
  changeset: FieldChangeset,
): FieldChangeset =>
  mapObjectValues(changeset, (change, key) => {
    const normalizedChange = normalizeValueChange(change);
    return key in base
      ? rebaseChange(normalizeValueChange(base[key]), normalizedChange)
      : normalizedChange;
  });

export type RelationTuple = AttributedValue & [ref: string, attrs: Fieldset];

export const isRelationTuple = (value: FieldValue): value is RelationTuple =>
  isAttributedValue(value) && typeof value[0] === "string";

export const getRelationRef = (
  value: FieldValue | undefined,
): string | undefined => {
  const ref = stripAttributes(value ?? null);
  return typeof ref === "string" ? ref : undefined;
};

const invalidEdit = (message: string): Result<never> =>
  fail("invalid-field-edit", message);

const describeValue = (value: FieldValue): string => JSON.stringify(value);

const findItemPosition = (
  list: FieldValue[],
  mutation: ListMutationRemove | ListMutationPatch,
): Result<number> => {
  const isPatch = isPatchMutation(mutation);
  const [kind, value] = mutation;
  const position = isPatch ? mutation[3] : mutation[2];
  const isMatch = (item: FieldValue) =>
    isAttributedValue(value)
      ? isEqual(item, value)
      : hasSameUnderlyingValue(item, value);

  if (position != null) {
    const index = position < 0 ? list.length + position : position;
    const item = list[index];
    if (item === undefined)
      return invalidEdit(
        `Cannot ${kind} at position ${position}: the list has ${list.length} value(s)`,
      );
    return value === null || isMatch(item)
      ? ok(index)
      : invalidEdit(
          `Cannot ${kind} ${describeValue(value)}: position ${index} holds ${describeValue(stripAttributes(item))}`,
        );
  }

  const matches = list.flatMap((item, index) => (isMatch(item) ? index : []));
  const last = matches.at(-1);
  if (last === undefined)
    return invalidEdit(
      `Cannot ${kind} ${describeValue(value)}: ${describeValue(value)} is not in the list`,
    );
  const isAmbiguous = isPatch
    ? matches.length > 1
    : matches.some((index) => !isEqual(list[index], list[last]));
  return isAmbiguous
    ? invalidEdit(
        `Cannot ${kind} ${describeValue(value)}: it is at the positions ${matches.join(", ")}. Give the position`,
      )
    : ok(last);
};

const resolveAttributeChanges = (
  attributes: Fieldset,
  changeset: FieldChangeset,
): Result<FieldChangeset> => {
  const result: FieldChangeset = {};
  for (const [key, value] of objEntries(changeset)) {
    const current = attributes[key] ?? null;
    const change = normalizeValueChange(value);
    if (!isSetChange(change) || change.length === 3) {
      const resolved = resolveValueChange(current, change);
      if (isErr(resolved)) return resolved;
      if (resolved.data) result[key] = compactValueChange(resolved.data);
      continue;
    }
    const next = change[1] ?? null;
    if (isEqual(next, current)) continue;
    if (next === null) result[key] = ["clear", current];
    else
      result[key] = compactValueChange(
        current === null ? ["set", next] : ["set", next, current],
      );
  }
  return ok(result);
};

const withoutEmptyAttributes = (item: FieldValue): FieldValue =>
  withAttributes(stripAttributes(item), getAttributes(item));

/**
 * Applies a stored mutation. A transaction from an earlier version can have no
 * position: a remove then means the last identical value, and a patch the first
 * equal one. It can also hold attributes with the value `null`.
 */
const applyMutation = (
  list: FieldValue[],
  mutation: ListMutation,
): FieldValue[] => {
  if (isInsertMutation(mutation)) {
    const position = mutation[2] ?? list.length;
    assertInRange(position, 0, list.length, "insert mutation position");
    return list.toSpliced(position, 0, mutation[1]);
  }
  if (isRemoveMutation(mutation)) {
    const value = withoutEmptyAttributes(mutation[1]);
    const items = list.map(withoutEmptyAttributes);
    const position =
      mutation[2] ?? items.findLastIndex((item) => isEqual(item, value));
    assertInArrayRange(position, list, "remove mutation position");
    assertEqual(items[position], value, "remove mutation value");
    return list.toSpliced(position, 1);
  }
  const [, value, attrChangeset] = mutation;
  const index =
    mutation[3] ??
    list.findIndex((item) => hasSameUnderlyingValue(item, value));
  assertInArrayRange(index, list, "patch mutation position");
  assertEqual(stripAttributes(list[index]!), value, "patch mutation value");
  const attributes = getAttributes(list[index]!);
  return list.with(
    index,
    withAttributes(value, applyChangeset(attributes, attrChangeset)),
  );
};

const resolveMutation = (
  list: FieldValue[],
  mutation: ListMutation,
): Result<ListMutation | null> => {
  if (isInsertMutation(mutation)) {
    const [, value] = mutation;
    const position = mutation[2] ?? list.length;
    return Number.isInteger(position) &&
      position >= 0 &&
      position <= list.length
      ? ok(["insert", value, position])
      : invalidEdit(
          `Cannot insert at position ${position}: the list has ${list.length} value(s)`,
        );
  }
  const found = findItemPosition(list, mutation);
  if (isErr(found)) return found;
  const item = list[found.data]!;
  if (isRemoveMutation(mutation)) return ok(["remove", item, found.data]);

  const changes = resolveAttributeChanges(getAttributes(item), mutation[2]);
  if (isErr(changes)) return changes;
  if (isObjectEmpty(changes.data)) return ok(null);
  const isRepeated =
    list.filter((it) => hasSameUnderlyingValue(it, item)).length > 1;
  return ok(
    createPatchMutation(
      stripAttributes(item),
      changes.data,
      isRepeated ? found.data : undefined,
    ),
  );
};

/**
 * The inverse can restore the original value only when each mutation has its
 * position, a remove the complete value, and an attribute change the previous
 * attribute.
 */
export const resolveValueChange = (
  current: FieldValue | undefined,
  change: ValueChange,
): Result<ValueChange | null> => {
  if (isPatchChange(change)) {
    if (current === null || current === undefined)
      return invalidEdit("Cannot patch attributes: the field has no value");
    const changes = resolveAttributeChanges(getAttributes(current), change[1]);
    if (isErr(changes)) return changes;
    return ok(isObjectEmpty(changes.data) ? null : ["patch", changes.data]);
  }
  if (!isSeqChange(change)) return ok(change);

  if (current !== null && current !== undefined && !Array.isArray(current))
    return invalidEdit("Cannot edit list values: the field holds one value");
  let list = (current ?? []) as FieldValue[];
  const mutations: ListMutation[] = [];
  for (const mutation of change[1]) {
    const resolved = resolveMutation(list, mutation);
    if (isErr(resolved)) return resolved;
    if (!resolved.data) continue;
    mutations.push(resolved.data);
    list = applyMutation(list, resolved.data);
  }
  return ok(mutations.length > 0 ? ["seq", mutations] : null);
};

export const patchMutationToChange = (
  current: FieldValue | undefined,
  mutation: ListMutationPatch,
): Result<ValueChange | null> => {
  const [, value, attrChangeset, position] = mutation;
  if (current !== null && current !== undefined) {
    const found = findItemPosition(
      [current],
      createPatchMutation(value, {}, position ?? 0),
    );
    if (isErr(found)) return found;
  }
  return resolveValueChange(current, ["patch", attrChangeset]);
};

/** See {@link resolveValueChange}. Leaves out the fields that do not change. */
export const resolveChangeset = (
  fields: Fieldset,
  changeset: FieldChangeset,
): Result<FieldChangeset> => {
  const result: FieldChangeset = {};
  for (const [key, value] of objEntries(changeset)) {
    const change = normalizeValueChange(value);
    if (!isSeqChange(change) && !isPatchChange(change)) {
      result[key] = value;
      continue;
    }
    const resolved = resolveValueChange(fields[key], change);
    if (isErr(resolved))
      return fail(
        resolved.error.key,
        `${key}: ${resolved.error.message}`,
        resolved.error,
      );
    if (resolved.data) result[key] = resolved.data;
  }
  return ok(result);
};

export const applyChange = (
  current: FieldValue,
  change: ValueChange,
): FieldValue => {
  if (isSetChange(change)) {
    const previous = getSetPrevious(change);
    if (current === null || current === undefined) {
      assertUndefined(previous, "change.previous");
    } else {
      assertEqual(current, previous, "change field");
    }
    return change[1];
  }
  if (isClearChange(change)) {
    assertEqual(current ?? null, change[1], "change field");
    return null;
  }
  if (isSeqChange(change)) {
    const list = current ?? [];
    assertType(
      list,
      (it): it is FieldValue[] => Array.isArray(it),
      "field value",
    );
    const result = change[1].reduce(applyMutation, list);
    return result.length === 0 ? null : result;
  }
  if (isPatchChange(change)) {
    if (current === null || current === undefined)
      assertFailed("Patch operation requires a value");
    return withAttributes(
      stripAttributes(current),
      applyChangeset(getAttributes(current), change[1]),
    );
  }
  if (isDiffChange(change)) {
    const text = stripAttributes(current);
    if (text !== null && text !== undefined && typeof text !== "string") {
      assertFailed(
        `Diff change requires string field value, got ${typeof text}`,
      );
    }
    const result = applyTextDiff(text ?? "", change[1]);
    if (isAttributedValue(current)) return [result, current[1]];
    return result === "" ? null : result;
  }
  assertFailed("Unknown change kind");
};

/**
 * Compute a per-key patch by applying each change against its prior value.
 * Every changeset key appears in the result, with `null` preserved for changes
 * that cleared or emptied the field. Use this when you need a storage patch
 * (e.g. to drive `json_patch`); use `applyChangeset` for the post-change
 * entity state.
 */
export const applyChangesetAsPatch = (
  fields: Fieldset,
  changeset: FieldChangeset,
): Fieldset =>
  mapObjectValues(changeset, (change, key) =>
    applyChange(fields[key], normalizeValueChange(change)),
  );

export const applyChangeset = (
  fields: Fieldset,
  changeset: FieldChangeset,
): Fieldset => {
  const applied = applyChangesetAsPatch(fields, changeset);
  return filterObjectValues({ ...fields, ...applied }, (value, key) => {
    if (key in applied) {
      if (value === null) {
        const change = normalizeValueChange(changeset[key]);
        return !isSeqChange(change);
      }
      return true;
    }
    return value !== null && !(Array.isArray(value) && value.length === 0);
  });
};

const squashPositionalMutation = (
  mutation: ListMutationInsert | ListMutationRemove,
  combinedMutations: ListMutation[],
): ListMutation | null => {
  const [kind, value, position] = mutation;

  if (kind === "remove") {
    const cancelIndex = combinedMutations.findIndex(
      (m) =>
        isInsertMutation(m) &&
        (m[2] === position || (m[2] == null && position == null)) &&
        isEqual(m[1], value),
    );

    if (cancelIndex !== -1) {
      const removedInsert = combinedMutations[
        cancelIndex
      ] as ListMutationInsert;
      const removedInsertPos = removedInsert[2];
      combinedMutations.splice(cancelIndex, 1);

      if (removedInsertPos != null) {
        for (let i = cancelIndex; i < combinedMutations.length; i++) {
          const m = combinedMutations[i]!;
          if (isPatchMutation(m)) {
            const [, patched, attrChangeset, patchPosition] = m;
            if (patchPosition != null && patchPosition > removedInsertPos)
              combinedMutations[i] = createPatchMutation(
                patched,
                attrChangeset,
                patchPosition - 1,
              );
            continue;
          }
          const pos = m[2];
          if (pos != null && pos > removedInsertPos) {
            combinedMutations[i] = [m[0], m[1], pos - 1];
          }
        }
      }
      return null;
    }
  }

  if (position == null) {
    return mutation;
  }

  let adjustedPosition = position;
  for (const m of combinedMutations) {
    if (isPatchMutation(m)) continue;
    const basePos = m[2];
    if (basePos == null) continue;
    if (m[0] === "insert" && basePos <= adjustedPosition) {
      adjustedPosition++;
    } else if (m[0] === "remove" && basePos < adjustedPosition) {
      adjustedPosition--;
    }
  }

  return [kind, value, adjustedPosition];
};

const squashPatchMutation = (
  mutation: ListMutationPatch,
  combinedMutations: ListMutation[],
): ListMutation => {
  const [, value, attrChangeset, position] = mutation;
  // A position refers to the list at that moment, and an insert or remove can
  // replace the patched value, so such patches stay apart.
  if (position != null) return mutation;
  const lastListEditIdx = combinedMutations.findLastIndex(
    (m) => !isPatchMutation(m),
  );
  const existingPatchIdx = combinedMutations.findIndex(
    (m, index) =>
      index > lastListEditIdx &&
      isPatchMutation(m) &&
      m[3] == null &&
      isEqual(m[1], value),
  );

  if (existingPatchIdx !== -1) {
    const existingPatch = combinedMutations[
      existingPatchIdx
    ] as ListMutationPatch;
    const squashedAttrs = squashChangesets(existingPatch[2], attrChangeset);
    combinedMutations.splice(existingPatchIdx, 1);
    return ["patch", value, squashedAttrs];
  }

  return mutation;
};

const getValueOrNull = (
  change: ValueChangeSet | ValueChangeClear,
): FieldValue => (isSetChange(change) ? change[1] : null);

const getPreviousOrNull = (
  change: ValueChangeSet | ValueChangeClear,
): FieldValue =>
  isSetChange(change) ? (getSetPrevious(change) ?? null) : change[1];

const makeSetOrClear = (
  value: FieldValue,
  previous: FieldValue | undefined,
): ValueChangeSet | ValueChangeClear => {
  if (value === null) return ["clear", previous!];
  if (previous === undefined) return ["set", value];
  return ["set", value, previous];
};

export const squashChange = (
  baseChange: ValueChange,
  change: ValueChange,
): ValueChange | null => {
  if (
    (isSetChange(baseChange) || isClearChange(baseChange)) &&
    (isSetChange(change) || isClearChange(change))
  ) {
    const changeValue = getValueOrNull(change);
    const basePrevious = getPreviousOrNull(baseChange);
    if (isEqual(changeValue, basePrevious)) return null;
    return makeSetOrClear(changeValue, basePrevious ?? undefined);
  }

  if (
    (isSetChange(baseChange) || isClearChange(baseChange)) &&
    isSeqChange(change)
  ) {
    const baseValue = getValueOrNull(baseChange);
    const basePrevious = getPreviousOrNull(baseChange);
    const resultValue = applyChange(baseValue, change);
    return makeSetOrClear(resultValue, basePrevious ?? undefined);
  }

  if (isSeqChange(baseChange) && isSeqChange(change)) {
    const combinedMutations = [...baseChange[1]];

    for (const nextMutation of change[1]) {
      let result: ListMutation | null;

      if (isPatchMutation(nextMutation)) {
        result = squashPatchMutation(nextMutation, combinedMutations);
      } else {
        result = squashPositionalMutation(nextMutation, combinedMutations);
      }

      if (result !== null) {
        combinedMutations.push(result);
      }
    }

    return ["seq", combinedMutations];
  }

  if (isPatchChange(baseChange) && isPatchChange(change)) {
    const squashedAttrs = squashChangesets(baseChange[1], change[1]);
    if (isObjectEmpty(squashedAttrs)) {
      return null;
    }
    return ["patch", squashedAttrs];
  }

  if (
    (isSetChange(baseChange) || isClearChange(baseChange)) &&
    isPatchChange(change)
  ) {
    const baseValue = getValueOrNull(baseChange);
    const basePrevious = getPreviousOrNull(baseChange);
    const resultValue = applyChange(baseValue, change);
    return makeSetOrClear(resultValue, basePrevious ?? undefined);
  }

  if (
    (isSetChange(baseChange) || isClearChange(baseChange)) &&
    isDiffChange(change)
  ) {
    const baseValue = getValueOrNull(baseChange);
    const basePrevious = getPreviousOrNull(baseChange);
    const resultValue = applyChange(baseValue, change);
    return makeSetOrClear(resultValue, basePrevious ?? undefined);
  }

  if (isDiffChange(baseChange) && isDiffChange(change)) {
    const composed = composeTextDiffs(baseChange[1], change[1]);
    if (composed.length === 0) return null;
    return ["diff", composed];
  }

  // diff or patch ⇨ set/clear: the base has no stored pre-value, but the
  // follow-up set/clear carries the value after the base as its `previous`. We
  // can recover the pre-value by applying the inverse of the base to it, then
  // fold everything into a single set/clear.
  if (
    (isDiffChange(baseChange) || isPatchChange(baseChange)) &&
    (isSetChange(change) || isClearChange(change))
  ) {
    const valueAfterBase = getPreviousOrNull(change);
    const valueBeforeBase = applyChange(
      valueAfterBase,
      inverseChange(baseChange),
    );
    const changeValue = getValueOrNull(change);
    if (isEqual(changeValue, valueBeforeBase)) return null;
    return makeSetOrClear(changeValue, valueBeforeBase ?? undefined);
  }

  assertFailed(`Cannot squash ${baseChange[0]} and ${change[0]} operations`);
};

export const squashChangesets = (
  base: FieldChangeset,
  changeset: FieldChangeset,
): FieldChangeset => {
  const squashedChanges = { ...base };
  for (const [key, change] of objEntries(changeset)) {
    const normalizedChange = normalizeValueChange(change);
    if (key in squashedChanges) {
      const squashed = squashChange(
        normalizeValueChange(squashedChanges[key]),
        normalizedChange,
      );
      if (squashed === null) {
        delete squashedChanges[key];
      } else {
        squashedChanges[key] = squashed;
      }
    } else {
      squashedChanges[key] = normalizedChange;
    }
  }

  return filterObjectValues(squashedChanges, (change) => {
    const normalized = normalizeValueChange(change);
    return !(isSeqChange(normalized) && normalized[1].length === 0);
  });
};

export const isListMutation = (value: unknown): value is ListMutation => {
  if (!Array.isArray(value)) return false;
  const [kind, ...payload] = value;
  if (kind === "patch")
    return (
      (payload.length === 2 || payload.length === 3) &&
      isPlainObject(payload[1])
    );
  return (
    (kind === "insert" || kind === "remove") &&
    (payload.length === 1 || payload.length === 2)
  );
};

export const isListMutationArray = (value: unknown): value is ListMutation[] =>
  Array.isArray(value) && value.length > 0 && value.every(isListMutation);

export const isInsertMutation = (
  mutation: ListMutation,
): mutation is ListMutationInsert => mutation[0] === "insert";

export const isRemoveMutation = (
  mutation: ListMutation,
): mutation is ListMutationRemove => mutation[0] === "remove";

export const isPatchMutation = (
  mutation: ListMutation,
): mutation is ListMutationPatch => mutation[0] === "patch";

// Seq mutations keep their order: each position refers to the list after the
// mutations before it, so a reorder changes the result.
const canonicalizeValueChange = (change: ValueChange): ValueChange => {
  if (isDiffChange(change)) {
    return ["diff", canonicalizeOps(change[1])];
  }
  return change;
};

export const canonicalizeFieldChangeset = (
  schema: EntitySchema,
  changeset: FieldChangeset,
): FieldChangeset =>
  transformEntries(changeset, (entries) =>
    entries
      .map(([key, value]) => {
        const fieldDef = schema.fields[key];
        if (fieldDef === undefined) return null;
        const normalized = normalizeValueChange(value);
        const canonical = canonicalizeValueChange(normalized);
        return [key, fieldDef.id, compactValueChange(canonical)] as const;
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      .sort((a, b) => a[1] - b[1])
      .map(
        ([key, _, value]) => [key, value] as [string, ValueChange | FieldValue],
      ),
  );

export const mapChangesetValues = (
  changeset: FieldChangeset,
  fn: (value: FieldValue) => FieldValue,
): FieldChangeset => {
  const mapDeep = (value: FieldValue): FieldValue => {
    if (Array.isArray(value))
      return value.map((item) => mapDeep(item as FieldValue)) as FieldValue;
    if (value !== null && typeof value === "object")
      return mapObjectValues(value as Record<string, FieldValue>, (v) =>
        mapDeep(v),
      ) as FieldValue;
    return fn(value);
  };

  return mapObjectValues(changeset, (value) => {
    const change = normalizeValueChange(value);
    if (isSetChange(change)) {
      return change.length === 3
        ? ["set", mapDeep(change[1]), mapDeep(change[2])]
        : ["set", mapDeep(change[1])];
    }
    if (isClearChange(change)) return ["clear", mapDeep(change[1])];
    if (isSeqChange(change)) {
      return [
        "seq",
        change[1].map((mutation): ListMutation => {
          if (isPatchMutation(mutation))
            return createPatchMutation(
              mutation[1],
              mapChangesetValues(mutation[2], fn),
              mutation[3],
            );
          const mapped = mapDeep(mutation[1]);
          return mutation[2] !== undefined
            ? [mutation[0], mapped, mutation[2]]
            : [mutation[0], mapped];
        }),
      ];
    }
    if (isPatchChange(change))
      return ["patch", mapChangesetValues(change[1], fn)];
    // diff — ops are not field values, pass through
    return change;
  }) as FieldChangeset;
};

export const canonicalizeEntitiesChangeset = <N extends NamespaceEditable>(
  schema: NamespaceSchema<N>,
  changeset: EntitiesChangeset<N>,
): EntitiesChangeset<N> =>
  transformEntries(changeset, (entries) =>
    entries
      .map(([ref, fieldChangeset]): [string, FieldChangeset] => [
        ref,
        canonicalizeFieldChangeset(schema, fieldChangeset),
      ])
      .sort((a, b) => a[0].localeCompare(b[0])),
  ) as EntitiesChangeset<N>;
