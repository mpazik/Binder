import type { ErrorObject, IsoTimestamp, ResultAsync } from "@binder/utils";
import type {
  EntityRef,
  FieldChangesetInput,
  Fieldset,
  RecordSchema,
  TransactionHash,
  TransactionInput,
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
};

export type TransactionProposal = {
  records: FieldChangesetInput[];
  message?: string;
  tags?: string[];
};
