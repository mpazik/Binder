import { type ErrorObject, isErr } from "@binder/utils";
import type {
  DataSource,
  SavedTransaction,
  StageSource,
} from "./data-source.ts";
import {
  isEdited,
  isLoaded,
  type LoadedTransaction,
  type TransactionState,
} from "./loaded-transaction.ts";
import { addSaveProblems, getSaveProblems } from "./save-transaction.ts";
import {
  addUnseenConflicts,
  buildStageEdit,
  canApplyStage,
  describeStageError,
  hasAddedRecords,
  hasEdits,
  type LoadedStage,
  loadStage,
  type StageOperation,
  withStage,
} from "./stage.ts";

export type StageCallbacks = {
  onStaged?: () => void;
  onSaved?: (saved: SavedTransaction) => void;
  onDiscarded?: () => void;
};

type StageEditorContext = {
  source: DataSource;
  stage: StageSource;
  stageName: string;
  getState: () => TransactionState;
  setState: (state: TransactionState) => void;
  getCallbacks: () => StageCallbacks;
};

export type StageActions = {
  save: () => Promise<void>;
  apply: () => Promise<void>;
  discard: () => Promise<void>;
  /** Loads the stage again. Edits that are not saved are lost. */
  reload: () => Promise<void>;
  unstageMissingRecords: () => Promise<void>;
};

const isLost = (error: ErrorObject) => error.key === "transaction-unconfirmed";
const isGone = (error: ErrorObject) => error.key === "stage-not-found";

const describeUnconfirmed = (
  operation: StageOperation,
  stageName: string,
): string => {
  const texts: Record<StageOperation, string> = {
    save: `your edits are in the ${stageName}. Nothing was applied. Try again.`,
    apply: `the ${stageName} was applied. Try again. It will not be applied twice.`,
    discard: `the ${stageName} was discarded. Try again.`,
  };
  return `The server does not respond, so it is not known if ${texts[operation]}`;
};

type StagedTransactionState = LoadedTransaction & { stage: LoadedStage };

export const createStageActions = ({
  source,
  stage,
  stageName,
  getState,
  setState,
  getCallbacks,
}: StageEditorContext): StageActions => {
  const goneText = `The ${stageName} no longer exists. Someone applied or discarded it.`;

  const load = (previous: LoadedStage) =>
    loadStage(source, stage, previous.revision + 1, stageName);

  /** Returns `null` when another operation runs. */
  const start = (operation: StageOperation) => {
    const state = getState();
    if (!isLoaded(state) || !state.stage) return null;
    const isRetry =
      state.status === "unconfirmed" &&
      state.unconfirmedOperation === operation;
    if (state.status !== "editing" && !isRetry) return null;
    const before = state as StagedTransactionState;
    setState({
      ...withStage(before, { notice: undefined }),
      status: "saving",
      error: undefined,
    });
    return { before, isRetry };
  };

  const returnToEditing = (
    before: LoadedTransaction,
    error: string,
    changes: Partial<LoadedStage> = {},
  ) =>
    setState({
      ...withStage(before, { notice: undefined, ...changes }),
      status: "editing",
      unconfirmedOperation: undefined,
      error,
    });

  const waitForRetry = (
    before: LoadedTransaction,
    unconfirmedOperation: StageOperation,
  ) =>
    setState({
      ...before,
      status: "unconfirmed",
      unconfirmedOperation,
      error: describeUnconfirmed(unconfirmedOperation, stageName),
    });

  const endAsUnknown = (before: LoadedTransaction, error: string) =>
    setState({
      ...before,
      status: "unknown",
      unconfirmedOperation: undefined,
      error,
    });

  const showStored = (next: LoadedTransaction, before: LoadedStage) => {
    const added = hasAddedRecords(next, before)
      ? ` More records have changes now. Review them before you apply the ${stageName}.`
      : "";
    setState(
      withStage(addUnseenConflicts(next, before), {
        notice: `Saved to the ${stageName}.${added}`,
      }),
    );
    getCallbacks().onStaged?.();
  };

  /** Only for a state without edits, because it replaces them. */
  const loadWithError = async (before: LoadedStage, error: string) => {
    const next = await load(before);
    setState(
      isLoaded(next)
        ? { ...next, error: [error, next.error].filter(Boolean).join(" ") }
        : next,
    );
  };

  const save = async () => {
    const started = start("save");
    if (!started) return;
    const { before, isRetry } = started;
    const toSend = buildStageEdit(before, before.stage);
    if (!toSend)
      return returnToEditing(
        before,
        `Nothing was saved. An edited record of this ${stageName} has no key or UID.`,
      );
    const { edit, sentIds } = toSend;
    const result = await stage.edit(edit);

    if (!isErr(result)) {
      const next = await load(before.stage);
      if (isLoaded(next)) return showStored(next, before.stage);
      if (next.status === "failed")
        setState({
          ...next,
          error: {
            ...next.error,
            message: `Your edits are in the ${stageName}, but it cannot be shown. ${describeStageError(next.error)}`,
          },
        });
      return getCallbacks().onStaged?.();
    }

    const { error } = result;
    if (isLost(error)) return waitForRetry(before, "save");
    if (isGone(error))
      return returnToEditing(before, `${goneText} Your edits were not saved.`);
    if (error.key === "stage-changed") {
      const next = await load(before.stage);
      const isStored =
        isRetry && isLoaded(next) && hasEdits(next, before, before.stage);
      if (isStored) return showStored(next, before.stage);
      return returnToEditing(
        before,
        isRetry
          ? `The ${stageName} changed, and it does not have all your edits. Load the new version to continue.`
          : `Someone changed this ${stageName}. Your edits were not saved. Load the new version to continue.`,
        { isOutdated: true },
      );
    }

    const problems = getSaveProblems(error);
    returnToEditing(
      {
        ...before,
        records: before.records.map((record) =>
          addSaveProblems(
            before.schema,
            record,
            problems.filter(({ index }) => sentIds[index] === record.id),
          ),
        ),
      },
      `Nothing was saved. ${describeStageError(error)}`,
    );
  };

  const apply = async () => {
    const state = getState();
    if (state.status === "editing" && !canApplyStage(state)) return;
    const started = start("apply");
    if (!started) return;
    const { before, isRetry } = started;
    const result = await stage.apply(before.stage.hash);
    if (!isErr(result)) {
      const { warnings } = result.data;
      setState({
        ...withStage(before, { notice: undefined }),
        status: "saved",
        unconfirmedOperation: undefined,
        error: undefined,
        warnings,
      });
      return getCallbacks().onSaved?.({ warnings });
    }
    const { error } = result;
    if (isLost(error)) return waitForRetry(before, "apply");
    if (isRetry)
      return endAsUnknown(
        before,
        `It is not known if this ${stageName} was applied. The first answer was lost, and the second attempt failed: ${describeStageError(error)}. Check the records in the workspace.`,
      );
    await loadWithError(
      before.stage,
      error.key === "stage-changed"
        ? `Nothing was applied, because someone changed this ${stageName}. Review the new version.`
        : error.key === "stage-conflict"
          ? "Nothing was applied, because the workspace changed."
          : `Nothing was applied. ${describeStageError(error)}`,
    );
  };

  const discardFailed = async (
    failed: Extract<TransactionState, { status: "failed" }>,
    hash: string,
  ) => {
    const result = await stage.discard(hash);
    if (isErr(result))
      return setState({
        ...failed,
        error: isLost(result.error)
          ? {
              ...result.error,
              message: describeUnconfirmed("discard", stageName),
            }
          : result.error,
      });
    setState({ status: "discarded" });
    getCallbacks().onDiscarded?.();
  };

  const discard = async () => {
    const state = getState();
    if (state.status === "failed" && state.stageHash !== undefined)
      return discardFailed(state, state.stageHash);
    const started = start("discard");
    if (!started) return;
    const { before, isRetry } = started;
    const result = await stage.discard(before.stage.hash);
    if (!isErr(result)) {
      setState({ status: "discarded" });
      return getCallbacks().onDiscarded?.();
    }
    const { error } = result;
    if (isLost(error)) return waitForRetry(before, "discard");
    if (isGone(error))
      return isRetry
        ? endAsUnknown(
            before,
            `The ${stageName} no longer exists. You discarded it, or someone applied it first. Check the records in the workspace.`,
          )
        : endAsUnknown(
            before,
            `${goneText} Check the records in the workspace.`,
          );
    const isOutdated = error.key === "stage-changed";
    const text = isOutdated
      ? `The ${stageName} was not discarded, because someone changed it.`
      : `The ${stageName} was not discarded. ${describeStageError(error)}`;
    if (isEdited(before)) returnToEditing(before, text, { isOutdated });
    else await loadWithError(before.stage, text);
  };

  const reload = async () => {
    const state = getState();
    if (!isLoaded(state) || !state.stage || state.status !== "editing") return;
    setState({ ...state, status: "saving", error: undefined });
    const next = await load(state.stage);
    const isUnreachable = next.status === "failed" && !next.stageHash;
    setState(
      isUnreachable
        ? { ...state, error: describeStageError(next.error) }
        : next,
    );
  };

  const unstageMissingRecords = async () => {
    const state = getState();
    if (state.status !== "failed" || state.stageHash === undefined) return;
    const { stageHash: hash, refsMissingInWorkspace: unstage } = state;
    const result = await stage.edit({ hash, unstage });
    // The first of two attempts can have changed the stage already.
    const isChanged = !isErr(result) || result.error.key === "stage-changed";
    if (!isChanged) return setState({ ...state, error: result.error });
    setState(await loadStage(source, stage, 0, stageName));
    getCallbacks().onStaged?.();
  };

  return { save, apply, discard, reload, unstageMissingRecords };
};
