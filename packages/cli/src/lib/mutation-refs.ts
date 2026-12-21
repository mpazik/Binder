import {
  compactValueChange,
  type EntityChangesetInput,
  type FieldChangeset,
  type NamespaceEditable,
  normalizeValueChange,
  type Transaction,
} from "@binder/repo";
import { getEntityOperation } from "../cli/ui.ts";

const isRef = (value: unknown): value is string | number =>
  typeof value === "string" || typeof value === "number";

/** A key that the input sets wins, because a renamed record no longer answers to the old reference. */
const namedRef = (
  input: EntityChangesetInput<NamespaceEditable>,
): string | undefined => {
  const { key, $ref, uid } = input as Record<string, unknown>;
  const ref = [key, $ref, uid].find(isRef);
  return ref === undefined ? undefined : String(ref);
};

const createdRef = (ref: string, changeset: FieldChangeset): string => {
  const key =
    changeset.key === undefined
      ? undefined
      : compactValueChange(normalizeValueChange(changeset.key));
  return typeof key === "string" ? key : ref;
};

export const mutationRefs = (
  namespace: NamespaceEditable,
  inputs: EntityChangesetInput<NamespaceEditable>[],
  transaction: Transaction,
): string[] => {
  const changes: Record<string, FieldChangeset> =
    namespace === "record" ? transaction.records : transaction.configs;
  const named = inputs.flatMap((input) => namedRef(input) ?? []);
  const created = Object.entries(changes)
    .filter(([, changeset]) => getEntityOperation(changeset) === "created")
    .map(([ref, changeset]) => createdRef(ref, changeset));
  return [...new Set([...named, ...created])];
};
