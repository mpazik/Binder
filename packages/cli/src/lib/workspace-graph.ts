import type { KnowledgeGraph } from "@binder/repo";

/**
 * Subscriptions and rollbacks stay internal, because they depend on which
 * process owns the workspace.
 */
export type WorkspaceGraph = Pick<
  KnowledgeGraph,
  | "fetchEntity"
  | "fetchTransaction"
  | "getConfigSchema"
  | "getRecordSchema"
  | "getSchema"
  | "listTransactions"
  | "search"
  | "update"
  | "version"
>;
