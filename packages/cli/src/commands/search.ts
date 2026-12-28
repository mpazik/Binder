import type { Argv } from "yargs";
import { fail, isErr, ok, type ResultAsync } from "@binder/utils";
import {
  type FieldsetNested,
  type Includes,
  type NamespaceEditable,
  type OrderBy,
  type PaginationInfo,
  type QueryParams,
  QueryParamsSchema,
  parseSerialFilters,
  type ReadonlyKnowledgeGraph,
} from "@binder/repo";
import {
  type CommandHandlerReadonly,
  type CommandHandlerWithDb,
  type GlobalOptions,
  runtimeWithDb,
  runtimeWithReadonlyRepo,
} from "../runtime.ts";
import { types } from "../cli/types.ts";
import {
  fieldsOption,
  limitOption,
  listFormatOption,
  namespaceOption,
  orderByOption,
  stageOption,
} from "../cli/options.ts";
import type { Ui } from "../cli/ui.ts";
import { type SerializeFormat, flatListFormats } from "../utils/serialize.ts";
import { isStdinPiped, readStdinAs } from "../cli/stdin.ts";
import { formatNamespaceReferencesList } from "../lib/reference.ts";
import { createStages } from "../lib/stages.ts";
import { tokenizeSearchQuery } from "../cli/search-query.ts";

type SearchArgs = {
  query: string[];
  namespace: NamespaceEditable;
  format?: SerializeFormat;
  limit?: number;
  fields?: Includes;
  orderBy?: OrderBy;
};

type SearchResult = { items: FieldsetNested[]; pagination: PaginationInfo };

const readQuery = async (args: SearchArgs): ResultAsync<QueryParams> => {
  if (isStdinPiped()) {
    const hasArgs =
      args.query.length > 0 ||
      args.fields !== undefined ||
      args.orderBy !== undefined;

    if (hasArgs)
      return fail(
        "conflicting-input",
        "Cannot combine stdin with positional arguments or query options. Put filters, includes, and orderBy in the JSON payload instead.",
      );

    const stdinResult = await readStdinAs(QueryParamsSchema);
    if (isErr(stdinResult)) return stdinResult;

    return ok({
      ...stdinResult.data,
      pagination: {
        ...stdinResult.data.pagination,
        limit: args.limit ?? stdinResult.data.pagination?.limit,
      },
    });
  }

  const tokens = tokenizeSearchQuery(args.query);
  if (isErr(tokens)) return tokens;
  const filters = parseSerialFilters(tokens.data);
  if (isErr(filters)) return filters;
  return ok({
    filters: filters.data,
    includes: args.fields,
    orderBy: args.orderBy,
    pagination: { limit: args.limit },
  });
};

const searchEntities = async (
  kg: ReadonlyKnowledgeGraph,
  args: SearchArgs,
  query: QueryParams,
): ResultAsync<SearchResult> => {
  const result = await kg.search(query, args.namespace);
  if (isErr(result)) return result;

  const formatted = await formatNamespaceReferencesList(
    kg,
    result.data.items,
    args.namespace,
  );
  if (isErr(formatted)) return formatted;
  return ok({ ...result.data, items: formatted.data });
};

const printResult = (ui: Ui, args: SearchArgs, result: SearchResult) => {
  const { items } = result;
  ui.printData(
    flatListFormats.includes(args.format!) ? items : result,
    args.format,
  );

  // query_length only reported for argv queries; stdin payloads are opaque by design.
  const telemetry: Record<string, unknown> = { result_count: items.length };
  if (!isStdinPiped() && args.query.length > 0) {
    telemetry.query_length = args.query.join(" ").length;
  }
  return ok({ telemetry });
};

const searchHandler: CommandHandlerReadonly<SearchArgs> = async ({
  kg,
  ui,
  args,
}) => {
  const query = await readQuery(args);
  if (isErr(query)) return query;
  const result = await searchEntities(kg, args, query.data);
  if (isErr(result)) return result;
  return printResult(ui, args, result.data);
};

const searchStagedHandler: CommandHandlerWithDb<
  SearchArgs & { stage: string }
> = async (ctx) => {
  const { kg, ui, args } = ctx;
  const query = await readQuery(args);
  if (isErr(query)) return query;
  const result = await createStages(ctx).preview(args.stage, () =>
    searchEntities(kg, args, query.data),
  );
  if (isErr(result)) return result;
  return printResult(ui, args, result.data);
};

const runSearch = runtimeWithReadonlyRepo(searchHandler);
// A stage is shown by applying it and rolling it back, which needs write access.
const runStagedSearch = runtimeWithDb(searchStagedHandler);

export const SearchCommand = types({
  command: "search [query..]",
  describe: "search using quick DSL (plain text or key=value)",
  builder: (yargs: Argv) =>
    yargs
      .positional("query", {
        describe:
          "plain text or grouped predicates (e.g. 'type=Task status=active'); quote literal values inside the argument: title=\"Discuss score>=3\"",
        type: "string",
        array: true,
        default: [],
      })
      .example(
        "$0 search 'score>=3' 'score<9'",
        "Repeated bounds form a range; same-direction bounds keep the tighter limit",
      )
      .example(
        "$0 search 'weekPeriod:range=[2026-W32,2026-W37]'",
        "Range endpoints must match a scalar number, date, datetime, or period field",
      )
      .example(
        '$0 search \'yearPeriod:range=["2024","2026"]\'',
        "Quote year endpoints inside the interval to keep them as period strings",
      )
      .epilog(
        "In range intervals, [] includes endpoints and () excludes them. Repeated equality/in values merge as alternatives. Repeated !=/notIn values merge as exclusions. Other mixed predicates on one field are errors.",
      )
      .options({
        ...namespaceOption,
        ...listFormatOption,
        ...limitOption,
        ...fieldsOption,
        ...orderByOption,
        ...stageOption,
      })
      .check(({ limit }) =>
        limit === undefined || (Number.isInteger(limit) && limit > 0)
          ? true
          : "Expected a positive whole number for 'limit'",
      ),
  handler: (args: SearchArgs & GlobalOptions & { stage?: string }) =>
    args.stage === undefined
      ? runSearch(args)
      : runStagedSearch({ ...args, stage: args.stage }),
});
