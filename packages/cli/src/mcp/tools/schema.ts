import { z } from "zod";
import { isErr, ok } from "@binder/utils";
import { renderSchemaPreview } from "../../schema/schema-preview.ts";
import { createStages } from "../../lib/stages.ts";
import { stageParameter } from "./stage.ts";
import { defineTool } from "./types.ts";

export const schemaToolName = "schema";

export const schemaTool = defineTool({
  name: schemaToolName,
  description: `Get the complete record schema showing all available types and fields.

Use this before searching, creating records or configuration entities to understand the available structure.`,
  parameters: z.object({ stage: stageParameter }),
  annotation: {
    readOnly: true,
  },
  async execute({ stage }, context) {
    const { kg } = context;
    const schemaResult =
      stage === undefined
        ? await kg.getRecordSchema()
        : await createStages(context).preview(stage, () =>
            kg.getRecordSchema(),
          );
    if (isErr(schemaResult)) return schemaResult;
    const schema = schemaResult.data;

    return ok({
      metadata: {
        typeCount: Object.keys(schema.types).length,
        fieldCount: Object.keys(schema.fields).length,
      },
      output: renderSchemaPreview(schema),
    });
  },
});
