import type { Argv } from "yargs";
import { fail, findSimilar, isErr, okVoid, type Result } from "@binder/utils";
import {
  type EntityKey,
  type EntityType,
  type Namespace,
  type NamespaceSchema,
  namespacesEditable,
} from "@binder/repo";
import {
  type CommandHandlerReadonly,
  type CommandHandlerWithDb,
  type GlobalOptions,
  runtimeWithDb,
  runtimeWithReadonlyRepo,
} from "../runtime.ts";
import { renderSchemaPreview } from "../schema/schema-preview.ts";
import { filterSchema } from "../schema/schema-filter.ts";
import { types } from "../cli/types.ts";
import { parseCommaSeparatedList, stageOption } from "../cli/options.ts";
import type { Ui } from "../cli/ui.ts";
import { createStages } from "../lib/stages.ts";
import {
  serializeItemFormats,
  type SerializeItemFormat,
} from "../utils/serialize.ts";

const schemaNamespaces = [
  ...namespacesEditable,
  "transaction",
] as const satisfies Namespace[];

const validateKeys = (
  keys: string[],
  knownKeys: Record<string, unknown>,
  errorKey: string,
  kind: "type" | "field",
) => {
  const unknown = keys.find((key) => !knownKeys[key]);
  if (!unknown) return undefined;

  const similar = findSimilar(Object.keys(knownKeys), unknown, { max: 3 });
  const suggestion =
    similar.length > 0
      ? `Did you mean ${similar.map((m) => `'${m.value}'`).join(", ")}?`
      : `Run 'binder schema' to list available ${kind} keys.`;

  return fail(errorKey, `Unknown ${kind} key: ${unknown}`, { suggestion });
};

type SchemaArgs = {
  namespace: Namespace;
  typeKeys?: EntityType[];
  types?: EntityType[];
  fields?: EntityKey[];
  format?: SerializeItemFormat;
};

const printSchema = (
  ui: Ui,
  args: SchemaArgs,
  schema: NamespaceSchema<Namespace>,
): Result<void> => {
  const typeKeys = [
    ...new Set([...(args.typeKeys ?? []), ...(args.types ?? [])]),
  ];
  const fieldKeys = [...new Set(args.fields ?? [])];

  if (typeKeys.length > 0) {
    const error = validateKeys(
      typeKeys,
      schema.types,
      "unknown-type-key",
      "type",
    );
    if (error) return error;
  }

  if (fieldKeys.length > 0) {
    const error = validateKeys(
      fieldKeys,
      schema.fields,
      "unknown-field-key",
      "field",
    );
    if (error) return error;
  }

  const filteredSchema =
    typeKeys.length > 0 || fieldKeys.length > 0
      ? filterSchema(schema, {
          typeKeys: typeKeys.length > 0 ? typeKeys : undefined,
          fieldKeys: fieldKeys.length > 0 ? fieldKeys : undefined,
        })
      : schema;

  if (args.format) {
    ui.printData(filteredSchema, args.format);
  } else {
    ui.println(renderSchemaPreview(filteredSchema));
  }

  return okVoid;
};

export const schemaHandler: CommandHandlerReadonly<SchemaArgs> = async ({
  kg,
  ui,
  args,
}) => {
  const schema = await kg.getSchema(args.namespace);
  if (isErr(schema)) return schema;
  return printSchema(ui, args, schema.data);
};

const schemaStagedHandler: CommandHandlerWithDb<
  SchemaArgs & { stage: string }
> = async (ctx) => {
  const { kg, ui, args } = ctx;
  const schema = await createStages(ctx).preview(args.stage, () =>
    kg.getSchema(args.namespace),
  );
  if (isErr(schema)) return schema;
  return printSchema(ui, args, schema.data);
};

const runSchema = runtimeWithReadonlyRepo(schemaHandler);
// A stage is shown by applying it and rolling it back, which needs write access.
const runStagedSchema = runtimeWithDb(schemaStagedHandler);

export const SchemaCommand = types({
  command: "schema [typeKeys..]",
  describe: "view schema (types and fields in structured format)",
  builder: (yargs: Argv) =>
    yargs
      .positional("typeKeys", {
        describe: "type keys to include",
        type: "string",
        array: true,
        default: [],
        coerce: (value: string[] | string) =>
          parseCommaSeparatedList<EntityType>(value),
      })
      .option("types", {
        describe: "comma-separated list of type names to include",
        type: "array",
        coerce: (value: string[] | string) =>
          parseCommaSeparatedList<EntityType>(value),
      })
      .option("fields", {
        alias: "f",
        describe: "comma-separated list of field keys to include",
        type: "array",
        coerce: (value: string[] | string) =>
          parseCommaSeparatedList<EntityKey>(value),
      })
      .options({
        namespace: {
          alias: "n",
          describe: "namespace",
          choices: schemaNamespaces,
          default: "record" as Namespace,
        },
        format: {
          describe: "output format",
          type: "string" as const,
          choices: serializeItemFormats,
        },
        ...stageOption,
      }),
  handler: (args: SchemaArgs & GlobalOptions & { stage?: string }) =>
    args.stage === undefined
      ? runSchema(args)
      : runStagedSchema({ ...args, stage: args.stage }),
});
