import type { ErrorObject, IsoTimestamp, ResultAsync } from "@binder/utils";
import type {
  EntityRef,
  FieldChangesetInput,
  Fieldset,
  RecordSchema,
  Transaction,
  TransactionHash,
  TransactionInput,
  TransactionRef,
} from "@binder/repo/model";
import type { RecordSearch } from "./editor.ts";

export type TransactInput = Pick<
  TransactionInput,
  "records" | "message" | "tags"
> & {
  /** Save only when this is still the hash of the latest transaction. */
  previous: TransactionHash;
  /** Identifies the transaction when it is sent again. Store it unchanged. */
  createdAt: IsoTimestamp;
};

export type PostSaveWarning = ErrorObject;

export type SavedTransaction = { warnings: PostSaveWarning[] };

export type DataSource = {
  getRecordSchema: () => ResultAsync<RecordSchema>;
  /** Fails with the key `entity-not-found` when the record does not exist. */
  fetchEntity: (ref: EntityRef) => ResultAsync<Fieldset>;
  search: RecordSearch;
  getVersion: () => ResultAsync<TransactionHash>;
  /**
   * Applies all changes or none. The backend sets the author. The `errors` of
   * a failed `KnowledgeGraph.update` are shown next to their fields.
   *
   * Two error keys have a meaning:
   * - `version-mismatch`: `previous` is not the latest transaction, so nothing
   *   was saved. The error data has the `transaction` saved directly after it.
   * - `transaction-unconfirmed`: the answer was lost, so the transaction can be
   *   saved or not. The editor sends the same input again.
   */
  transact: (input: TransactInput) => ResultAsync<SavedTransaction>;
  /**
   * Reads one saved transaction by id or hash. The editors do not use it. Fails
   * with the key `transaction-not-found` when the transaction does not exist.
   */
  fetchTransaction?: (ref: TransactionRef) => ResultAsync<Transaction>;
};

export type TransactionProposal = {
  /** A change to a list must name a linked record as it is stored, by UID. */
  records: FieldChangesetInput[];
  message?: string;
  tags?: string[];
};

export type StagedTransaction = {
  /** Identifies this content of the stage. */
  hash: string;
  author: string;
  message?: string;
  records?: FieldChangesetInput[];
  configs?: FieldChangesetInput[];
};

export type StageEdit = {
  hash: string;
  message?: string;
  records?: FieldChangesetInput[];
  /** Must also work for a record that is no longer in the workspace. */
  unstage?: EntityRef[];
};

/**
 * One named stage: a transaction that is prepared but not saved to the
 * workspace.
 *
 * `edit`, `apply` and `discard` take the hash of the content that the user has
 * seen. Error keys with a meaning:
 * - `stage-changed`: the stage has another hash, so nothing was done.
 * - `stage-not-found`: someone applied or discarded the stage.
 * - `stage-conflict`: the workspace changed fields that the stage also changes.
 *   The error data has `errors` with the `namespace`, `index` and `field`.
 * - `transaction-unconfirmed`: the answer was lost, so it is not known if the
 *   request was carried out.
 */
export type StageSource = {
  /** The schema as it is after the stage is applied. */
  getRecordSchema: () => ResultAsync<RecordSchema>;
  read: () => ResultAsync<StagedTransaction>;
  /** Fails when the stage cannot be applied. */
  validate: () => ResultAsync<void>;
  /** Reads a config record of the workspace, without the stage. */
  fetchConfig: (ref: EntityRef) => ResultAsync<Fieldset>;
  /** Changes only the stage. The workspace stays as it is. */
  edit: (edit: StageEdit) => ResultAsync<void>;
  /** Saves the stage to the workspace as one transaction and removes it. */
  apply: (hash: string) => ResultAsync<SavedTransaction>;
  discard: (hash: string) => ResultAsync<void>;
};
