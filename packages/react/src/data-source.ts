import type { ResultAsync } from "@binder/utils";
import type {
  EntityRef,
  FieldChangesetInput,
  Fieldset,
  RecordSchema,
  TransactionInput,
} from "@binder/repo/model";
import type { RecordSearch } from "./editor.ts";

export type DataSource = {
  getRecordSchema: () => ResultAsync<RecordSchema>;
  /** Fails with the key `entity-not-found` when the record does not exist. */
  fetchEntity: (ref: EntityRef) => ResultAsync<Fieldset>;
  search: RecordSearch;
  /**
   * Applies all changes or none. The backend sets the author. The `errors` of
   * a failed `KnowledgeGraph.update` are shown next to their fields.
   */
  transact: (
    input: Pick<TransactionInput, "records" | "message" | "tags">,
  ) => ResultAsync<void>;
};

export type TransactionProposal = {
  records: FieldChangesetInput[];
  message?: string;
  tags?: string[];
};
