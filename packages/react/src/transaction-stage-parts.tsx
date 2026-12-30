import { type ReactElement, useState } from "react";
import type { FieldValue } from "@binder/repo/model";
import { ArrowIcon } from "./icons.tsx";
import { isSameValue } from "./record-draft.ts";
import type { StagedConfig } from "./stage.ts";
import type { StageState } from "./transaction-editor.tsx";

const actionNames = { create: "New", update: "Change", delete: "Delete" };

const formatValue = (value: FieldValue | undefined): string =>
  isSameValue(value, null)
    ? "—"
    : typeof value === "string"
      ? value
      : JSON.stringify(value);

const StagedConfigRecord = ({
  stageName,
  config: { kind, type, name, fields, problems },
  isLocked,
  onRemove,
}: {
  stageName: string;
  config: StagedConfig;
  isLocked: boolean;
  onRemove?: () => void;
}): ReactElement => {
  const action = `${actionNames[kind]} ${type}`;
  const title = `${action}: ${name}`;
  return (
    <section
      data-slot="binder-transaction-record"
      data-kind={kind}
      aria-label={title}
      tabIndex={-1}
      inert={isLocked}
    >
      <header data-slot="binder-transaction-record-header">
        <h3>
          <span data-slot="binder-record-action">{action}</span>
          <span data-slot="binder-record-name">{name}</span>
        </h3>
        {onRemove && (
          <button
            type="button"
            data-slot="binder-discard"
            aria-label={`Remove from ${stageName}: ${title}`}
            onClick={onRemove}
          >
            {`Remove from ${stageName}`}
          </button>
        )}
      </header>
      {problems.length > 0 && (
        <ul data-slot="binder-field-errors">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}
      {fields.length > 0 && (
        <dl data-slot="binder-record-changes">
          {fields.map(({ key, stored, value }) => (
            <div key={key} data-slot="binder-record-change">
              <dt data-slot="binder-field-label">{key}</dt>
              <dd data-slot="binder-config-value">
                {kind === "create" ? (
                  formatValue(value)
                ) : (
                  <span data-slot="binder-change">
                    <del>{formatValue(stored)}</del>
                    <ArrowIcon />
                    <ins>{formatValue(value)}</ins>
                  </span>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
};

export const StagedConfigs = ({
  stageName,
  configs,
  isLocked,
  onRemove,
}: {
  stageName: string;
  configs: StagedConfig[];
  isLocked: boolean;
  onRemove?: (index: number) => void;
}): ReactElement => (
  <section data-slot="binder-staged-configs" aria-label="Configuration changes">
    <p data-slot="binder-transaction-summary">
      {`Configuration changes in this ${stageName}. They change the workspace for all records. You can remove them here, but not edit them.`}
    </p>
    {configs.map((config, index) => (
      <StagedConfigRecord
        key={config.ref}
        stageName={stageName}
        config={config}
        isLocked={isLocked}
        onRemove={onRemove && (() => onRemove(index))}
      />
    ))}
  </section>
);

const getApplyLabel = ({ changeCount, configs }: StageState): string => {
  const changes = `${changeCount} ${changeCount === 1 ? "change" : "changes"}`;
  return configs.length > 0
    ? `Apply ${changes} (${configs.length} configuration)`
    : `Apply ${changes}`;
};

const getHint = (stage: StageState, canSave: boolean): string | undefined => {
  if (stage.isOutdated) return undefined;
  if (stage.hasConflicts)
    return "The workspace changed. Check the marked records.";
  if (canSave)
    return `Save your edits to the ${stage.name} before you apply it.`;
  if (stage.changeCount === 0) return `This ${stage.name} has no changes.`;
  return stage.notice;
};

const DiscardQuestion = ({
  stageName,
  onKeep,
  onDiscard,
}: {
  stageName: string;
  onKeep: () => void;
  onDiscard: () => void;
}): ReactElement => (
  <div
    role="group"
    aria-label={`Discard the ${stageName}`}
    data-slot="binder-stage-actions"
  >
    <span>
      {`Discard all changes of this ${stageName}? You cannot restore them.`}
    </span>
    <button
      type="button"
      data-slot="binder-stage-action"
      autoFocus
      onClick={onKeep}
    >
      {`Keep ${stageName}`}
    </button>
    <button
      type="button"
      data-slot="binder-stage-action"
      data-kind="danger"
      onClick={() => {
        onKeep();
        onDiscard();
      }}
    >
      {`Discard ${stageName}`}
    </button>
  </div>
);

export const FailedStage = ({
  stageName,
  message,
  onUnstageMissing,
  onDiscard,
}: {
  stageName: string;
  message: string;
  onUnstageMissing?: () => void;
  onDiscard: () => void;
}): ReactElement => {
  const [isAsking, setAsking] = useState(false);
  return (
    <div data-slot="binder-transaction">
      <p role="alert" data-slot="binder-transaction-error">
        {`This ${stageName} cannot be shown. `}
        {message}
      </p>
      {isAsking ? (
        <DiscardQuestion
          stageName={stageName}
          onKeep={() => setAsking(false)}
          onDiscard={onDiscard}
        />
      ) : (
        <div data-slot="binder-stage-actions">
          <button
            type="button"
            data-slot="binder-stage-action"
            data-kind="danger"
            onClick={() => setAsking(true)}
          >
            {`Discard ${stageName}…`}
          </button>
          {onUnstageMissing && (
            <button
              type="button"
              data-slot="binder-stage-action"
              onClick={onUnstageMissing}
            >
              {`Remove these changes from ${stageName}`}
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export const StageActionBar = ({
  stage,
  isWorking,
  canSave,
  onSave,
}: {
  stage: StageState;
  isWorking: boolean;
  canSave: boolean;
  onSave: () => void;
}): ReactElement => {
  const [isAsking, setAsking] = useState(false);
  if (isAsking)
    return (
      <DiscardQuestion
        stageName={stage.name}
        onKeep={() => setAsking(false)}
        onDiscard={() => void stage.discard()}
      />
    );
  return (
    <div data-slot="binder-stage-actions">
      <span role="status" data-slot="binder-transaction-status">
        {isWorking ? "Working…" : getHint(stage, canSave)}
      </span>
      {stage.isOutdated && !isWorking && (
        <button
          type="button"
          data-slot="binder-stage-action"
          onClick={() => void stage.reload()}
        >
          Drop my edits and load the new version
        </button>
      )}
      <button
        type="button"
        data-slot="binder-stage-action"
        data-kind="danger"
        aria-disabled={isWorking}
        onClick={() => {
          if (!isWorking) setAsking(true);
        }}
      >
        {`Discard ${stage.name}…`}
      </button>
      <button
        type="button"
        data-slot="binder-stage-action"
        // A disabled button would lose the focus during a save.
        aria-disabled={!canSave}
        onClick={() => {
          if (canSave) onSave();
        }}
      >
        {`Save to ${stage.name}`}
      </button>
      <button
        type="button"
        data-slot="binder-save"
        aria-disabled={!stage.canApply}
        onClick={() => {
          if (stage.canApply) void stage.apply();
        }}
      >
        {getApplyLabel(stage)}
      </button>
    </div>
  );
};
