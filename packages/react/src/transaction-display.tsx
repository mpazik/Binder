import { type ReactElement, useEffect, useState } from "react";
import {
  type ErrorObject,
  isErr,
  ok,
  type ResultAsync,
  tryCatch,
} from "@binder/utils";
import {
  type EntityType,
  type FieldChangeset,
  type FieldDef,
  type Fieldset,
  isClearChange,
  isDeleteOp,
  isDiffChange,
  isInsertMutation,
  isInsertOp,
  isPatchChange,
  isPatchMutation,
  isRemoveMutation,
  isSeqChange,
  normalizeValueChange,
  type RecordSchema,
  type TextDiffOp,
  type Transaction,
  type ValueChange,
} from "@binder/repo/model";
import {
  type CommittedRecord,
  describeCommittedRecord,
  getFieldOrPlain,
} from "./committed-record.ts";
import type { DataSource } from "./data-source.ts";
import type { RecordLinkOptions } from "./editor.ts";
import { FieldDisplay, type FieldDisplayProps } from "./field-display.tsx";
import { ArrowIcon } from "./icons.tsx";
import {
  type WorkspaceVersion,
  WorkspaceVersionContext,
} from "./linked-record.ts";
import { Change, ListChange } from "./record-changes.tsx";
import { isSameValue } from "./record-draft.ts";
import { describeError } from "./save-transaction.ts";
import { useLatest } from "./use-latest.ts";

const actionNames = { create: "New", update: "Change", delete: "Delete" };

/** A record schema says nothing about the fields of config records. */
const noSchema = { fields: {}, types: {} } as RecordSchema;

type ChangeOptions = Omit<RecordLinkOptions, "relationLayouts"> &
  Pick<FieldDisplayProps, "displays"> & { schema: RecordSchema };

const AttributeChanges = ({
  changeset,
  ...options
}: ChangeOptions & { changeset: FieldChangeset }): ReactElement => (
  <>
    {Object.entries(changeset).map(([key, change]) => {
      const field = getFieldOrPlain(options.schema, key);
      return (
        <span key={key} data-slot="binder-attribute-change">
          {`${field.name ?? key}: `}
          <CommittedChange
            field={field}
            change={normalizeValueChange(change)}
            {...options}
          />
        </span>
      );
    })}
  </>
);

/** The transaction stores only the changed parts, not the text around them. */
const TextChange = ({ ops }: { ops: TextDiffOp[] }): ReactElement => (
  <span data-slot="binder-text-change">
    {ops.map((op, index) => {
      if (isInsertOp(op)) return <ins key={index}>{op[1]}</ins>;
      if (isDeleteOp(op)) return <del key={index}>{op[1]}</del>;
      return <span key={index}> … </span>;
    })}
  </span>
);

const CommittedChange = ({
  field,
  change,
  ...options
}: ChangeOptions & { field: FieldDef; change: ValueChange }): ReactElement => {
  const { schema: _, ...links } = options;
  if (isDiffChange(change)) return <TextChange ops={change[1]} />;
  if (isPatchChange(change))
    return (
      <span data-slot="binder-change">
        <AttributeChanges changeset={change[1]} {...options} />
      </span>
    );
  if (isSeqChange(change)) {
    const mutations = change[1];
    return (
      <span data-slot="binder-change">
        <ListChange
          field={field}
          removed={mutations.filter(isRemoveMutation).map(([, value]) => value)}
          added={mutations.filter(isInsertMutation).map(([, value]) => value)}
          {...links}
        />
        {mutations
          .filter(isPatchMutation)
          .map(([, value, changeset], index) => (
            <span key={index} data-slot="binder-change">
              <FieldDisplay field={field} value={[value]} {...links} />
              <AttributeChanges changeset={changeset} {...options} />
            </span>
          ))}
      </span>
    );
  }
  const [stored, value] = isClearChange(change)
    ? [change[1], null]
    : [change[2], change[1]];
  return (
    <span data-slot="binder-change">
      <Change field={field} stored={stored} value={value} {...links} />
    </span>
  );
};

type RecordNameProps = Pick<
  RecordLinkOptions,
  "getRecordHref" | "recordItems"
> & {
  name: string;
  current: Fieldset | undefined;
};

const RecordName = ({
  name,
  current,
  getRecordHref,
  recordItems,
}: RecordNameProps): ReactElement => {
  if (!current) return <>{name}</>;
  const href = getRecordHref?.(String(current.uid));
  const Item = recordItems?.[String(current.type)];
  if (Item)
    return (
      <Item record={current} label={name} href={href} linkAttributes={{}} />
    );
  return href ? (
    <a data-slot="binder-value-link" href={href}>
      {name}
    </a>
  ) : (
    <>{name}</>
  );
};

const CommittedRecordDisplay = ({
  record: { kind, name, rename, fields },
  typeName,
  current,
  relationLayouts,
  ...options
}: ChangeOptions &
  Pick<RecordLinkOptions, "relationLayouts"> & {
    record: CommittedRecord;
    typeName: string;
    current?: Fieldset;
  }): ReactElement => {
  const { schema: _, ...links } = options;
  const action = `${actionNames[kind]} ${typeName}`;
  const recordName = (
    <RecordName
      name={name}
      current={current}
      getRecordHref={options.getRecordHref}
      recordItems={options.recordItems}
    />
  );
  return (
    <section
      data-slot="binder-transaction-record"
      data-kind={kind}
      aria-label={`${action}: ${name}`}
    >
      <header data-slot="binder-transaction-record-header">
        <h3>
          <span data-slot="binder-record-action">{action}</span>
          <span data-slot="binder-record-name">
            {rename ? (
              <span data-slot="binder-change">
                {isSameValue(rename.stored, null) ? (
                  <FieldDisplay field={rename.field} value={null} />
                ) : (
                  <del>
                    <FieldDisplay field={rename.field} value={rename.stored} />
                  </del>
                )}
                <ArrowIcon />
                <ins>{recordName}</ins>
              </span>
            ) : (
              recordName
            )}
          </span>
        </h3>
      </header>
      {fields.length > 0 && (
        <dl data-slot="binder-record-changes">
          {fields.map((it) => (
            <div key={it.field.key} data-slot="binder-record-change">
              <dt data-slot="binder-field-label">
                {it.field.name ?? it.field.key}
              </dt>
              <dd>
                {"change" in it ? (
                  <CommittedChange
                    field={it.field}
                    change={it.change}
                    {...options}
                  />
                ) : (
                  <FieldDisplay
                    field={it.field}
                    value={it.value}
                    relationLayouts={relationLayouts}
                    {...links}
                  />
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
};

type Workspace = {
  schema: RecordSchema;
  currentByUid: ReadonlyMap<string, Fieldset>;
};

type TransactionSource = Pick<DataSource, "getRecordSchema" | "search">;

const loadWorkspace = async (
  source: TransactionSource,
  uids: string[],
): ResultAsync<Workspace> => {
  const [schema, found] = await Promise.all([
    source.getRecordSchema(),
    uids.length > 0
      ? source.search({
          filters: { uid: { op: "in", value: uids } },
          pagination: { limit: uids.length },
        })
      : ok({ items: [] }),
  ]);
  if (isErr(schema)) return schema;
  if (isErr(found)) return found;
  return ok({
    schema: schema.data,
    currentByUid: new Map(
      found.data.items.map((record) => [String(record.uid), record]),
    ),
  });
};

type WorkspaceState =
  | { status: "loading" }
  | { status: "failed"; error: ErrorObject }
  | ({ status: "ready" } & Workspace);

const useWorkspace = (
  source: TransactionSource,
  { hash, records }: Pick<Transaction, "hash" | "records">,
  version: WorkspaceVersion,
): WorkspaceState => {
  const [loaded, setLoaded] = useState<{
    key: string;
    state: WorkspaceState;
  }>();
  const latestSource = useLatest(source);
  const key = JSON.stringify([hash, Object.keys(records)]);
  useEffect(() => {
    let isCurrent = true;
    const [, uids] = JSON.parse(key) as [string, string[]];
    void loadWorkspace(latestSource.current, uids).then((result) => {
      if (!isCurrent) return;
      const state: WorkspaceState = isErr(result)
        ? { status: "failed", error: result.error }
        : { status: "ready", ...result.data };
      setLoaded((previous) => {
        const isShown =
          previous?.key === key && previous.state.status === "ready";
        return isShown && isErr(result) ? previous : { key, state };
      });
    });
    return () => {
      isCurrent = false;
    };
  }, [key, latestSource, version]);
  return loaded?.key === key ? loaded.state : { status: "loading" };
};

const Failure = ({ error }: { error: ErrorObject }): ReactElement => (
  <p role="alert" data-slot="binder-transaction-error">
    {describeError(error)}
  </p>
);

export type TransactionDisplayProps = Omit<RecordLinkOptions, "search"> &
  Pick<FieldDisplayProps, "displays"> & {
    transaction: Pick<Transaction, "hash" | "records" | "configs">;
    dataSource: TransactionSource;
    /**
     * Change it when the workspace changes, to update names and links. The old
     * ones stay visible until the new ones are read, and when that fails.
     */
    workspaceVersion?: string | number;
  };

export const TransactionDisplay = ({
  transaction,
  dataSource,
  workspaceVersion,
  ...options
}: TransactionDisplayProps): ReactElement => {
  const workspace = useWorkspace(dataSource, transaction, workspaceVersion);
  if (workspace.status === "loading")
    return (
      <p role="status" data-slot="binder-transaction-status">
        Loading…
      </p>
    );
  if (workspace.status === "failed") return <Failure error={workspace.error} />;

  const { schema, currentByUid } = workspace;
  const described = tryCatch(() => ({
    configs: Object.entries(transaction.configs).map(([key, changeset]) =>
      describeCommittedRecord(noSchema, key, changeset),
    ),
    records: Object.entries(transaction.records).map(([uid, changeset]) =>
      describeCommittedRecord(schema, uid, changeset, currentByUid.get(uid)),
    ),
  }));
  if (isErr(described)) return <Failure error={described.error} />;

  const { configs, records } = described.data;
  const { search } = dataSource;
  if (configs.length + records.length === 0)
    return <p data-slot="binder-record-unchanged">No changes</p>;
  return (
    <WorkspaceVersionContext value={workspaceVersion}>
      <div data-slot="binder-transaction">
        <div data-slot="binder-transaction-records">
          {configs.map((config) => (
            <CommittedRecordDisplay
              key={`config-${config.ref}`}
              record={config}
              typeName={config.type ?? "configuration"}
              schema={noSchema}
            />
          ))}
          {records.map((record) => (
            <CommittedRecordDisplay
              key={record.ref}
              record={record}
              typeName={
                schema.types[record.type as EntityType]?.name ??
                record.type ??
                "record"
              }
              schema={schema}
              current={currentByUid.get(record.ref)}
              search={search}
              {...options}
            />
          ))}
        </div>
      </div>
    </WorkspaceVersionContext>
  );
};
