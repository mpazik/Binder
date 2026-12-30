import type { McpTool } from "./types.ts";
import { readTransactionTool } from "./read-transaction.ts";
import { schemaTool } from "./schema.ts";
import { searchTool } from "./search.ts";
import { stageTool } from "./stage.ts";
import { transactTool } from "./transact.ts";

const coreTools: McpTool[] = [
  schemaTool,
  searchTool,
  transactTool,
  readTransactionTool,
  stageTool,
];

export const getToolsForRequest = (): McpTool[] => coreTools;
